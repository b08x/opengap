/**
 * Tests for the Codex CLI adapter (export + import).
 *
 * Uses Node.js built-in test runner (node --test).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { exportToCodex, exportToCodexBundle, exportToCodexString } from './codex.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeAgentDir(opts: {
  name?: string;
  description?: string;
  soul?: string;
  rules?: string;
  model?: string;
  skills?: Array<{ name: string; description: string; instructions: string }>;
}): string {
  const dir = mkdtempSync(join(tmpdir(), 'gitagent-codex-test-'));

  const modelBlock = opts.model
    ? `model:\n  preferred: ${opts.model}\n`
    : '';

  writeFileSync(
    join(dir, 'agent.yaml'),
    `spec_version: '0.1.0'\nname: ${opts.name ?? 'test-agent'}\nversion: '0.1.0'\ndescription: '${opts.description ?? 'A test agent'}'\n${modelBlock}`,
    'utf-8',
  );

  if (opts.soul !== undefined) {
    writeFileSync(join(dir, 'SOUL.md'), opts.soul, 'utf-8');
  }

  if (opts.rules !== undefined) {
    writeFileSync(join(dir, 'RULES.md'), opts.rules, 'utf-8');
  }

  if (opts.skills) {
    for (const skill of opts.skills) {
      const skillDir = join(dir, 'skills', skill.name);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, 'SKILL.md'),
        `---\nname: ${skill.name}\ndescription: '${skill.description}'\n---\n\n${skill.instructions}\n`,
        'utf-8',
      );
    }
  }

  return dir;
}

// ---------------------------------------------------------------------------
// exportToCodex
// ---------------------------------------------------------------------------

describe('exportToCodex', () => {
  test('produces instructions and config objects', () => {
    const dir = makeAgentDir({ name: 'my-agent', description: 'My test agent' });
    const result = exportToCodex(dir);
    assert.ok(typeof result.instructions === 'string');
    assert.ok(typeof result.config === 'object');
  });

  test('instructions include agent name and description', () => {
    const dir = makeAgentDir({ name: 'demo-agent', description: 'Demo description' });
    const { instructions } = exportToCodex(dir);
    assert.match(instructions, /demo-agent/);
    assert.match(instructions, /Demo description/);
  });

  test('instructions include SOUL.md content', () => {
    const dir = makeAgentDir({ soul: '# Soul\n\nBe helpful and precise.' });
    const { instructions } = exportToCodex(dir);
    assert.match(instructions, /Be helpful and precise/);
  });

  test('instructions include RULES.md content', () => {
    const dir = makeAgentDir({ rules: '# Rules\n\nNever share credentials.' });
    const { instructions } = exportToCodex(dir);
    assert.match(instructions, /Never share credentials/);
  });

  test('instructions include skill content', () => {
    const dir = makeAgentDir({
      skills: [
        { name: 'web-search', description: 'Search the web', instructions: 'Use the search tool.' },
      ],
    });
    const { instructions } = exportToCodex(dir);
    assert.match(instructions, /web-search/);
    assert.match(instructions, /Use the search tool/);
  });

  test('config is empty when no model is set', () => {
    const dir = makeAgentDir({});
    const { config } = exportToCodex(dir);
    assert.deepEqual(config, {});
  });

  test('config.model set for OpenAI models (no provider emitted)', () => {
    const dir = makeAgentDir({ model: 'gpt-4o' });
    const { config } = exportToCodex(dir);
    assert.equal(config.model, 'gpt-4o');
    assert.equal(config.provider, undefined);
  });

  test('config.model set for o-series models (no provider emitted)', () => {
    const dir = makeAgentDir({ model: 'o3-mini' });
    const { config } = exportToCodex(dir);
    assert.equal(config.model, 'o3-mini');
    assert.equal(config.provider, undefined);
  });

  test('config.provider is openai-compatible for claude models', () => {
    const dir = makeAgentDir({ model: 'claude-sonnet-4-5' });
    const { config } = exportToCodex(dir);
    assert.equal(config.model, 'claude-sonnet-4-5');
    assert.equal(config.provider, 'openai-compatible');
  });

  test('config.provider is ollama for llama models', () => {
    const dir = makeAgentDir({ model: 'llama3.1' });
    const { config } = exportToCodex(dir);
    assert.equal(config.model, 'llama3.1');
    assert.equal(config.provider, 'ollama');
  });

  test('config.provider is ollama for mistral models', () => {
    const dir = makeAgentDir({ model: 'mistral-7b' });
    const { config } = exportToCodex(dir);
    assert.equal(config.model, 'mistral-7b');
    assert.equal(config.provider, 'ollama');
  });
});

// ---------------------------------------------------------------------------
// exportToCodexString
// ---------------------------------------------------------------------------

describe('exportToCodexString', () => {
  test('contains AGENTS.md and codex.json section headers', () => {
    const dir = makeAgentDir({ name: 'str-agent', description: 'String export test' });
    const result = exportToCodexString(dir);
    assert.match(result, /=== AGENTS\.md ===/);
    assert.match(result, /=== codex\.json ===/);
  });

  test('contains agent name in output', () => {
    const dir = makeAgentDir({ name: 'string-agent', description: 'desc' });
    const result = exportToCodexString(dir);
    assert.match(result, /string-agent/);
  });

  test('codex.json section is valid JSON', () => {
    const dir = makeAgentDir({ model: 'gpt-4o' });
    const result = exportToCodexString(dir);
    const jsonStart = result.indexOf('# === codex.json ===\n') + '# === codex.json ===\n'.length;
    const jsonStr = result.slice(jsonStart).trim();
    assert.doesNotThrow(() => JSON.parse(jsonStr));
    const parsed = JSON.parse(jsonStr);
    assert.equal(parsed.model, 'gpt-4o');
  });

  test('codex.json is {} when no model set', () => {
    const dir = makeAgentDir({});
    const result = exportToCodexString(dir);
    const jsonStart = result.indexOf('# === codex.json ===\n') + '# === codex.json ===\n'.length;
    const jsonStr = result.slice(jsonStart).trim();
    assert.deepEqual(JSON.parse(jsonStr), {});
  });
});

// ---------------------------------------------------------------------------
// exportToCodexBundle — standalone & plugin
// ---------------------------------------------------------------------------

function makeWorkflowFixture(dir: string): void {
  const wfDir = join(dir, 'workflows');
  mkdirSync(wfDir, { recursive: true });
  writeFileSync(
    join(wfDir, 'release-check.yaml'),
    `name: release-check
description: Verify release readiness
triggers:
  - pre-release
steps:
  lint:
    agent: reviewer
    prompt: Run lint and typecheck.
    outputs:
      - lint-report
`,
    'utf-8',
  );
}

function makeMultiAgentFixture(): string {
  const dir = makeAgentDir({
    name: 'orchestrator',
    description: 'Coordinates specialized sub-agents',
    model: 'gpt-5-codex',
    soul: '# Orchestrator\n\nDelegate tasks cleanly.',
    rules: '# Rules\n\nAlways verify outputs.',
    skills: [
      {
        name: 'code-review',
        description: 'Review pull requests',
        instructions: 'Check correctness and tests.',
      },
    ],
  });

  // Add MCP server in agent.yaml
  const existingAgentYaml = readFileSync(join(dir, 'agent.yaml'), 'utf-8');
  writeFileSync(
    join(dir, 'agent.yaml'),
    `${existingAgentYaml}author: Syncopated\nmcp_servers:\n  github:\n    command: npx\n    args:\n      - -y\n      - '@modelcontextprotocol/server-github'\n`,
    'utf-8',
  );

  // Add MCP tool YAML
  const toolsDir = join(dir, 'tools');
  mkdirSync(toolsDir, { recursive: true });
  writeFileSync(
    join(toolsDir, 'docs.yaml'),
    `name: docs\ntype: mcp\nurl: https://docs.example.com/mcp\n`,
    'utf-8',
  );

  // Add hooks/hooks.yaml
  const hooksDir = join(dir, 'hooks');
  mkdirSync(hooksDir, { recursive: true });
  writeFileSync(
    join(hooksDir, 'hooks.yaml'),
    `hooks:\n  - name: guard-bash\n    event: pre_tool_use\n    matcher: Bash\n    command: ./scripts/guard.sh\n    timeout: 15\n`,
    'utf-8',
  );

  // Add workflow
  makeWorkflowFixture(dir);

  // Add sub-agent
  const subDir = join(dir, 'agents', 'reviewer');
  mkdirSync(subDir, { recursive: true });
  writeFileSync(
    join(subDir, 'agent.yaml'),
    `spec_version: '0.1.0'\nname: reviewer\nversion: '0.1.0'\ndescription: 'Reviews diffs and tests'\n`,
    'utf-8',
  );
  writeFileSync(join(subDir, 'SOUL.md'), '# Reviewer\n\nFocus on edge cases.', 'utf-8');

  return dir;
}

describe('exportToCodexBundle — single-agent standalone', () => {
  test('emits <name>.toml, skills/, converted workflow skills, and AGENTS.md without plugin.json', () => {
    const srcDir = makeAgentDir({
      name: 'solo-codex',
      description: 'Standalone Codex agent',
      model: 'gpt-5-codex',
      soul: 'Be concise.\n\n```ts\nconst x = """triple""";\n```',
      rules: 'Verify with tests.',
      skills: [
        { name: 'refactor', description: 'Refactor code', instructions: 'Keep functions small.' },
      ],
    });
    makeWorkflowFixture(srcDir);
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-codex-standalone-'));

    try {
      const result = exportToCodexBundle(srcDir, { outputDir: outDir });
      assert.equal(result.mode, 'standalone');
      assert.equal(result.agentName, 'solo-codex');

      const tomlPath = join(outDir, 'solo-codex.toml');
      assert.equal(existsSync(tomlPath), true);
      const toml = readFileSync(tomlPath, 'utf-8');
      assert.match(toml, /name = "solo-codex"/);
      assert.match(toml, /description = "Standalone Codex agent"/);
      assert.match(toml, /model = "gpt-5-codex"/);
      assert.match(toml, /developer_instructions = """/);
      assert.match(toml, /""\\"/);

      assert.equal(existsSync(join(outDir, 'AGENTS.md')), true);
      assert.equal(existsSync(join(outDir, 'skills', 'refactor', 'SKILL.md')), true);

      const wfSkillPath = join(outDir, 'skills', 'release-check', 'SKILL.md');
      assert.equal(existsSync(wfSkillPath), true);
      const wfSkill = readFileSync(wfSkillPath, 'utf-8');
      assert.match(wfSkill, /name: release-check/);
      assert.match(wfSkill, /Verify release readiness/);
      assert.match(wfSkill, /Run lint and typecheck\./);

      assert.equal(existsSync(join(outDir, '.codex-plugin', 'plugin.json')), false);
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

describe('exportToCodexBundle — multi-agent plugin', () => {
  test('emits plugin bundle, companion .codex/agents/*.toml, and merges marketplace.json non-destructively', () => {
    const srcDir = makeMultiAgentFixture();
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-codex-plugin-'));

    try {
      // Seed unrelated marketplace entry
      const marketplaceDir = join(outDir, '.agents', 'plugins');
      mkdirSync(marketplaceDir, { recursive: true });
      writeFileSync(
        join(marketplaceDir, 'marketplace.json'),
        JSON.stringify(
          {
            name: 'custom-marketplace',
            plugins: [
              {
                name: 'existing-plugin',
                source: { source: 'local', path: './.codex/plugins/existing-plugin' },
              },
            ],
          },
          null,
          2,
        ),
        'utf-8',
      );

      const result = exportToCodexBundle(srcDir, { outputDir: outDir });
      assert.equal(result.mode, 'plugin');
      assert.equal(result.agentName, 'orchestrator');

      const pluginJsonPath = join(outDir, '.codex-plugin', 'plugin.json');
      assert.equal(existsSync(pluginJsonPath), true);
      const pluginJson = JSON.parse(readFileSync(pluginJsonPath, 'utf-8'));
      assert.equal(pluginJson.name, 'orchestrator');
      assert.equal(pluginJson.skills, './skills/');
      assert.equal(pluginJson.mcpServers, './.mcp.json');
      assert.equal(pluginJson.hooks, './hooks.json');

      assert.equal(existsSync(join(outDir, 'skills', 'code-review', 'SKILL.md')), true);
      assert.equal(existsSync(join(outDir, 'skills', 'release-check', 'SKILL.md')), true);

      const mcpJson = JSON.parse(readFileSync(join(outDir, '.mcp.json'), 'utf-8'));
      assert.equal(mcpJson.mcpServers.github.type, 'stdio');
      assert.equal(mcpJson.mcpServers.github.command, 'npx');
      assert.equal(mcpJson.mcpServers.docs.type, 'streamable-http');
      assert.equal(mcpJson.mcpServers.docs.url, 'https://docs.example.com/mcp');

      const hooksJson = JSON.parse(readFileSync(join(outDir, 'hooks.json'), 'utf-8'));
      assert.ok(Array.isArray(hooksJson.hooks.PreToolUse));
      assert.equal(hooksJson.hooks.PreToolUse[0].matcher, 'Bash');
      assert.equal(hooksJson.hooks.PreToolUse[0].hooks[0].command, './scripts/guard.sh');

      assert.equal(existsSync(join(outDir, '.codex', 'agents', 'orchestrator.toml')), true);
      const reviewerTomlPath = join(outDir, '.codex', 'agents', 'reviewer.toml');
      assert.equal(existsSync(reviewerTomlPath), true);
      const reviewerToml = readFileSync(reviewerTomlPath, 'utf-8');
      assert.match(reviewerToml, /name = "reviewer"/);
      assert.match(reviewerToml, /model = "gpt-5-codex"/);

      const marketplace = JSON.parse(readFileSync(join(marketplaceDir, 'marketplace.json'), 'utf-8'));
      assert.equal(marketplace.name, 'custom-marketplace');
      assert.equal(marketplace.plugins.length, 2);
      assert.equal(marketplace.plugins[0].name, 'existing-plugin');
      assert.equal(marketplace.plugins[1].name, 'orchestrator');
      assert.deepEqual(marketplace.plugins[1].source, { source: 'local', path: '.' });
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

describe('exportToCodexBundle — --install path resolution', () => {
  test('resolves workspace and global paths for standalone and plugin exports', () => {
    const singleDir = makeAgentDir({
      name: 'solo-install',
      skills: [{ name: 's1', description: 'Skill 1', instructions: 'Do s1.' }],
    });
    const multiDir = makeMultiAgentFixture();
    const fakeCwd = mkdtempSync(join(tmpdir(), 'opengap-codex-cwd-'));
    const fakeHome = mkdtempSync(join(tmpdir(), 'opengap-codex-home-'));

    try {
      const wsStandalone = exportToCodexBundle(singleDir, {
        install: 'workspace',
        cwd: fakeCwd,
        homeDir: fakeHome,
      });
      assert.equal(wsStandalone.outputDir, fakeCwd);
      assert.equal(existsSync(join(fakeCwd, '.codex', 'agents', 'solo-install.toml')), true);
      assert.equal(existsSync(join(fakeCwd, '.agents', 'skills', 's1', 'SKILL.md')), true);
      assert.equal(existsSync(join(fakeCwd, 'AGENTS.md')), true);

      const glStandalone = exportToCodexBundle(singleDir, {
        install: 'global',
        cwd: fakeCwd,
        homeDir: fakeHome,
      });
      assert.equal(glStandalone.outputDir, fakeHome);
      assert.equal(existsSync(join(fakeHome, '.codex', 'agents', 'solo-install.toml')), true);
      assert.equal(existsSync(join(fakeHome, '.agents', 'skills', 's1', 'SKILL.md')), true);
      assert.equal(existsSync(join(fakeHome, '.codex', 'AGENTS.md')), true);

      const wsPlugin = exportToCodexBundle(multiDir, {
        install: 'workspace',
        cwd: fakeCwd,
        homeDir: fakeHome,
      });
      assert.equal(wsPlugin.outputDir, join(fakeCwd, '.codex', 'plugins', 'orchestrator'));
      assert.equal(existsSync(join(wsPlugin.outputDir, '.codex-plugin', 'plugin.json')), true);
      assert.equal(existsSync(join(fakeCwd, '.codex', 'agents', 'orchestrator.toml')), true);
      assert.equal(existsSync(join(fakeCwd, '.codex', 'agents', 'reviewer.toml')), true);
      const wsMarketplace = JSON.parse(
        readFileSync(join(fakeCwd, '.agents', 'plugins', 'marketplace.json'), 'utf-8'),
      );
      assert.equal(wsMarketplace.plugins[0].source.path, './.codex/plugins/orchestrator');

      const glPlugin = exportToCodexBundle(multiDir, {
        install: 'global',
        cwd: fakeCwd,
        homeDir: fakeHome,
      });
      assert.equal(glPlugin.outputDir, join(fakeHome, '.codex', 'plugins', 'orchestrator'));
      assert.equal(existsSync(join(glPlugin.outputDir, '.codex-plugin', 'plugin.json')), true);
      assert.equal(existsSync(join(fakeHome, '.codex', 'agents', 'orchestrator.toml')), true);
      const glMarketplace = JSON.parse(
        readFileSync(join(fakeHome, '.agents', 'plugins', 'marketplace.json'), 'utf-8'),
      );
      assert.equal(glMarketplace.plugins[0].source.path, './.codex/plugins/orchestrator');
    } finally {
      rmSync(singleDir, { recursive: true, force: true });
      rmSync(multiDir, { recursive: true, force: true });
      rmSync(fakeCwd, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

describe('CLI integration: opengap export -f codex', () => {
  test('supports -o, --install workspace, and exits non-zero on invalid --install', () => {
    const cliEntry = resolve('dist/index.js');
    const helpOut = execFileSync('node', [cliEntry, 'export', '--help'], {
      encoding: 'utf-8',
    });
    assert.match(helpOut, /codex/);
    assert.match(helpOut, /--install/);

    const srcDir = makeAgentDir({
      name: 'cli-codex',
      description: 'CLI test agent',
      skills: [{ name: 'cli-skill', description: 'Skill', instructions: 'Run CLI.' }],
    });
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-codex-cli-out-'));
    const wsDir = mkdtempSync(join(tmpdir(), 'opengap-codex-cli-ws-'));

    try {
      const stdout = execFileSync(
        'node',
        [cliEntry, 'export', '-f', 'codex', '-d', srcDir, '-o', outDir],
        { encoding: 'utf-8' },
      );
      assert.match(stdout, /Exported cli-codex \(standalone\)/);
      assert.equal(existsSync(join(outDir, 'cli-codex.toml')), true);
      assert.equal(existsSync(join(outDir, 'AGENTS.md')), true);

      const wsStdout = execFileSync(
        'node',
        [cliEntry, 'export', '-f', 'codex', '-d', srcDir, '--install', 'workspace'],
        { encoding: 'utf-8', cwd: wsDir },
      );
      assert.match(wsStdout, /Exported cli-codex \(standalone\)/);
      assert.equal(existsSync(join(wsDir, '.codex', 'agents', 'cli-codex.toml')), true);
      assert.equal(existsSync(join(wsDir, '.agents', 'skills', 'cli-skill', 'SKILL.md')), true);

      const invalidRun = spawnSync(
        'node',
        [cliEntry, 'export', '-f', 'codex', '-d', srcDir, '--install', 'invalid-scope'],
        { encoding: 'utf-8' },
      );
      assert.notEqual(invalidRun.status, 0);
      assert.match(invalidRun.stderr + invalidRun.stdout, /Invalid --install scope/);
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
      rmSync(wsDir, { recursive: true, force: true });
    }
  });
});
