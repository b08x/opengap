import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  autoAdaptModels,
  extractAgentModelTargets,
  ModelDiscoveryError,
  resolveModelsForExport,
  type AgentModelTarget,
} from './model-adaptation.js';
import type { DiscoveryResult } from './model-discovery.js';

const EMPTY_DISCOVERY: DiscoveryResult = {
  providers: [],
  models: [],
  checkedSources: {
    configPaths: ['/home/user/.codex/config.toml'],
    envVars: ['OPENAI_API_KEY', 'OPENROUTER_API_KEY'],
    localEndpoints: ['http://127.0.0.1:11434'],
  },
};

const SAMPLE_DISCOVERY: DiscoveryResult = {
  providers: [
    {
      id: 'openrouter',
      name: 'OpenRouter',
      source: 'target-config',
      sourceLabel: '~/.vibe/config.toml',
      apiBase: 'https://openrouter.ai/api/v1',
      apiKeyEnvVar: 'OPENROUTER_API_KEY',
      openaiCompatible: true,
      models: [
        {
          id: 'anthropic/claude-sonnet-4',
          providerId: 'openrouter',
          source: 'target-config',
          sourceLabel: '~/.vibe/config.toml',
          tier: 'balanced',
          apiBase: 'https://openrouter.ai/api/v1',
          apiKeyEnvVar: 'OPENROUTER_API_KEY',
          openaiCompatible: true,
        },
      ],
    },
    {
      id: 'openai',
      name: 'OpenAI',
      source: 'env',
      sourceLabel: 'OPENAI_API_KEY',
      apiBase: 'https://api.openai.com/v1',
      apiKeyEnvVar: 'OPENAI_API_KEY',
      openaiCompatible: true,
      models: [
        {
          id: 'gpt-4o',
          providerId: 'openai',
          source: 'env',
          sourceLabel: 'OPENAI_API_KEY',
          tier: 'balanced',
        },
        {
          id: 'gpt-4o-mini',
          providerId: 'openai',
          source: 'env',
          sourceLabel: 'OPENAI_API_KEY',
          tier: 'fast',
        },
      ],
    },
  ],
  models: [
    {
      id: 'anthropic/claude-sonnet-4',
      providerId: 'openrouter',
      source: 'target-config',
      sourceLabel: '~/.vibe/config.toml',
      tier: 'balanced',
      apiBase: 'https://openrouter.ai/api/v1',
      apiKeyEnvVar: 'OPENROUTER_API_KEY',
      openaiCompatible: true,
    },
    {
      id: 'gpt-4o',
      providerId: 'openai',
      source: 'env',
      sourceLabel: 'OPENAI_API_KEY',
      tier: 'balanced',
    },
    {
      id: 'gpt-4o-mini',
      providerId: 'openai',
      source: 'env',
      sourceLabel: 'OPENAI_API_KEY',
      tier: 'fast',
    },
  ],
  checkedSources: EMPTY_DISCOVERY.checkedSources,
};

describe('model-adaptation', () => {
  it('bypasses discovery and errors for system-prompt format', async () => {
    const res = await resolveModelsForExport({
      format: 'system-prompt',
      targets: [{ key: 'lead', name: 'lead', role: 'lead' }],
      discovery: EMPTY_DISCOVERY,
    });
    assert.deepEqual(res, {});
  });

  it('throws ModelDiscoveryError listing checkedSources when zero models are discovered', async () => {
    await assert.rejects(
      () =>
        resolveModelsForExport({
          format: 'codex',
          targets: [{ key: 'lead', name: 'lead', role: 'lead' }],
          discovery: EMPTY_DISCOVERY,
        }),
      err => {
        assert.ok(err instanceof ModelDiscoveryError);
        assert.match(err.message, /\/home\/user\/\.codex\/config\.toml/);
        assert.match(err.message, /OPENAI_API_KEY/);
        assert.match(err.message, /127\.0\.0\.1:11434/);
        return true;
      },
    );
  });

  it('applies --model override even when discovery is empty', async () => {
    const res = await resolveModelsForExport({
      format: 'codex',
      targets: [
        { key: 'lead', name: 'lead', role: 'lead', configuredModel: 'old-model' },
        { key: 'worker', name: 'worker', role: 'sub-agent' },
      ],
      discovery: EMPTY_DISCOVERY,
      explicitModel: 'custom/my-model',
    });
    assert.equal(res.lead?.model, 'custom/my-model');
    assert.equal(res.lead?.source, 'explicit');
    assert.equal(res.agents?.worker?.model, 'custom/my-model');
  });

  it('auto-adapts deterministically in non-interactive mode without invoking wizard', async () => {
    let wizardCalled = false;
    const targets: AgentModelTarget[] = [
      { key: 'lead', name: 'lead', role: 'lead', configuredModel: 'unavailable-model' },
      { key: 'helper', name: 'helper', role: 'sub-agent', configuredModel: 'gpt-4o-mini' },
    ];

    const res = await resolveModelsForExport({
      format: 'vibe',
      targets,
      discovery: SAMPLE_DISCOVERY,
      noInteractive: true,
      isTTY: true,
      runWizard: async () => {
        wizardCalled = true;
        return {};
      },
    });

    assert.equal(wizardCalled, false);
    assert.equal(res.lead?.model, 'anthropic/claude-sonnet-4');
    assert.equal(res.lead?.source, 'adapted');
    assert.equal(res.agents?.helper?.model, 'gpt-4o-mini');
    assert.equal(res.agents?.helper?.source, 'original');
  });

  it('triggers wizard in TTY when --wizard is set or any target is unset/unavailable', async () => {
    let wizardCalls = 0;
    const targets: AgentModelTarget[] = [{ key: 'lead', name: 'lead', role: 'lead', configuredModel: 'gpt-4o' }];

    // Available model, no --wizard => no wizard
    await resolveModelsForExport({
      format: 'codex',
      targets,
      discovery: SAMPLE_DISCOVERY,
      isTTY: true,
      runWizard: async () => {
        wizardCalls++;
        return {};
      },
    });
    assert.equal(wizardCalls, 0);

    // Available model, --wizard => triggers wizard
    await resolveModelsForExport({
      format: 'codex',
      targets,
      discovery: SAMPLE_DISCOVERY,
      wizard: true,
      isTTY: true,
      runWizard: async () => {
        wizardCalls++;
        return {};
      },
    });
    assert.equal(wizardCalls, 1);

    // Unset model => triggers wizard
    await resolveModelsForExport({
      format: 'codex',
      targets: [{ key: 'lead', name: 'lead', role: 'lead' }],
      discovery: SAMPLE_DISCOVERY,
      isTTY: true,
      runWizard: async () => {
        wizardCalls++;
        return {};
      },
    });
    assert.equal(wizardCalls, 2);
  });

  it('extractAgentModelTargets reads lead and sub-agent manifests without mutating source agent.yaml', () => {
    const dir = mkdtempSync(join(tmpdir(), 'opengap-targets-'));
    try {
      const leadYaml = 'name: lead-agent\nversion: 1.0.0\ndescription: Lead\nmodel:\n  preferred: claude-3-5-sonnet\nagents:\n  sub1:\n    description: Sub 1\n';
      const subYaml = 'name: sub1\nversion: 1.0.0\ndescription: Sub 1\nmodel:\n  preferred: gpt-4o-mini\n';
      writeFileSync(join(dir, 'agent.yaml'), leadYaml);
      mkdirSync(join(dir, 'agents', 'sub1'), { recursive: true });
      writeFileSync(join(dir, 'agents', 'sub1', 'agent.yaml'), subYaml);

      const targets = extractAgentModelTargets(dir);
      assert.equal(targets.length, 2);
      assert.equal(targets[0]?.key, 'lead');
      assert.equal(targets[0]?.configuredModel, 'claude-3-5-sonnet');
      assert.equal(targets[1]?.key, 'sub1');
      assert.equal(targets[1]?.configuredModel, 'gpt-4o-mini');

      // Source files untouched
      assert.equal(readFileSync(join(dir, 'agent.yaml'), 'utf-8'), leadYaml);
      assert.equal(readFileSync(join(dir, 'agents', 'sub1', 'agent.yaml'), 'utf-8'), subYaml);

      // Pure autoAdaptModels check (target-config > env priority)
      const adapted = autoAdaptModels(targets, SAMPLE_DISCOVERY, 'openai');
      assert.equal(adapted.lead?.model, 'anthropic/claude-sonnet-4');
      assert.equal(adapted.agents?.sub1?.model, 'gpt-4o-mini');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
