/**
 * Tests for the Antigravity CLI adapter.
 *
 * Uses Node.js built-in test runner (node --test).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import yaml from 'js-yaml';

import { exportToAntigravity } from './antigravity.js';

function parseFrontmatter(content: string): {
  data: Record<string, unknown>;
  body: string;
} {
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(match, 'Expected YAML frontmatter');
  return {
    data: yaml.load(match[1]) as Record<string, unknown>,
    body: match[2],
  };
}

function makeSingleAgentFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'opengap-agy-single-'));
  writeFileSync(
    join(dir, 'agent.yaml'),
    [
      "spec_version: '0.1.0'",
      'name: solo-helper',
      "version: '0.2.0'",
      "description: 'A standalone helper agent'",
      'model:',
      '  preferred: google/gemini-2.5-pro',
      'skills:',
      '  - code-review',
    ].join('\n'),
    'utf-8',
  );
  writeFileSync(join(dir, 'SOUL.md'), 'Be concise and accurate.', 'utf-8');
  writeFileSync(join(dir, 'PROMPT.md'), 'Always verify diffs.', 'utf-8');
  writeFileSync(join(dir, 'RULES.md'), '- Never skip tests.', 'utf-8');

  const skillDir = join(dir, 'skills', 'code-review', 'references');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(dir, 'skills', 'code-review', 'SKILL.md'),
    "---\nname: code-review\ndescription: 'Review code diffs'\n---\n\nCheck edge cases.\n",
    'utf-8',
  );
  writeFileSync(join(skillDir, 'checklist.md'), '# Checklist\n- Check types', 'utf-8');

  mkdirSync(join(dir, 'workflows'), { recursive: true });
  writeFileSync(
    join(dir, 'workflows', 'daily-check.yaml'),
    [
      'name: daily-check',
      "description: 'Run daily repository checks'",
      'triggers:',
      '  - manual',
      'steps:',
      '  lint:',
      '    prompt: Run linter across src/',
      '    outputs: [report]',
    ].join('\n'),
    'utf-8',
  );

  return dir;
}

function makeMultiAgentFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'opengap-agy-multi-'));
  writeFileSync(
    join(dir, 'agent.yaml'),
    [
      "spec_version: '0.1.0'",
      'name: team-orchestrator',
      "version: '1.0.0'",
      "description: 'Multi-agent orchestrator'",
      'skills:',
      '  - planning',
      'mcp_servers:',
      '  inline-srv:',
      '    command: node',
      '    args: [server.js]',
    ].join('\n'),
    'utf-8',
  );
  writeFileSync(join(dir, 'SOUL.md'), 'Coordinate sub-agents.', 'utf-8');
  writeFileSync(join(dir, 'PROMPT.md'), 'Delegate bounded tasks.', 'utf-8');
  writeFileSync(join(dir, 'RULES.md'), '- Enforce SOD boundaries.', 'utf-8');
  writeFileSync(join(dir, 'DUTIES.md'), '| Role | Duties |\n| --- | --- |\n| maker | code |', 'utf-8');

  mkdirSync(join(dir, 'skills', 'planning'), { recursive: true });
  writeFileSync(
    join(dir, 'skills', 'planning', 'SKILL.md'),
    "---\nname: planning\ndescription: 'Plan work'\n---\n\nWrite plan.\n",
    'utf-8',
  );

  mkdirSync(join(dir, 'tools'), { recursive: true });
  writeFileSync(
    join(dir, 'tools', 'catalog-mcp.yaml'),
    [
      'name: catalog-mcp',
      'type: mcp',
      'transport: stdio',
      'command: uv',
      'args: [run, python, -m, catalog.mcp]',
    ].join('\n'),
    'utf-8',
  );

  mkdirSync(join(dir, 'hooks'), { recursive: true });
  writeFileSync(
    join(dir, 'hooks', 'hooks.yaml'),
    [
      'hooks:',
      '  - name: pre-bash-guard',
      '    event: pre_tool_use',
      '    matcher: run_command',
      '    command: ./scripts/guard.sh',
      '    timeout: 15',
    ].join('\n'),
    'utf-8',
  );

  mkdirSync(join(dir, 'workflows'), { recursive: true });
  writeFileSync(
    join(dir, 'workflows', 'ship-it.yaml'),
    [
      'name: ship-it',
      "description: 'Plan and build feature'",
      'steps:',
      '  plan:',
      '    agent: planner',
      '    prompt: Create plan',
      '  build:',
      '    agent: builder',
      '    depends_on: [plan]',
      '    prompt: Build feature',
    ].join('\n'),
    'utf-8',
  );

  for (const sub of ['planner', 'builder']) {
    const subDir = join(dir, 'agents', sub);
    mkdirSync(subDir, { recursive: true });
    writeFileSync(
      join(subDir, 'agent.yaml'),
      [
        "spec_version: '0.1.0'",
        `name: ${sub}`,
        "version: '0.1.0'",
        `description: '${sub} sub-agent'`,
        'skills:',
        '  - planning',
      ].join('\n'),
      'utf-8',
    );
    writeFileSync(join(subDir, 'SOUL.md'), `You are ${sub}.`, 'utf-8');
    writeFileSync(join(subDir, 'PROMPT.md'), `Execute ${sub} tasks.`, 'utf-8');
  }

  return dir;
}

describe('exportToAntigravity — single-agent standalone', () => {
  test('emits agents/, skills/, commands/, rules/ and omits plugin.json', () => {
    const srcDir = makeSingleAgentFixture();
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-agy-out-'));
    try {
      const result = exportToAntigravity(srcDir, { outputDir: outDir });
      assert.equal(result.mode, 'standalone');
      assert.equal(result.agentName, 'solo-helper');
      assert.equal(existsSync(join(outDir, 'plugin.json')), false);

      const agentMdPath = join(outDir, 'agents', 'solo-helper.md');
      assert.equal(existsSync(agentMdPath), true);
      const parsed = parseFrontmatter(readFileSync(agentMdPath, 'utf-8'));
      assert.equal(parsed.data.name, 'solo-helper');
      assert.equal(parsed.data.mainAgent, true);
      assert.equal(parsed.data.subagent, false);
      assert.deepEqual(parsed.data.skills, ['../skills/code-review']);
      assert.deepEqual(parsed.data.rules, ['../rules/solo-helper.md']);
      assert.match(parsed.body, /^# System Prompt/m);
      assert.match(parsed.body, /Be concise and accurate\./);
      assert.match(parsed.body, /Always verify diffs\./);

      assert.equal(existsSync(join(outDir, 'skills', 'code-review', 'SKILL.md')), true);
      assert.equal(
        existsSync(join(outDir, 'skills', 'code-review', 'references', 'checklist.md')),
        true,
      );
      assert.equal(existsSync(join(outDir, 'commands', 'daily-check.md')), true);
      assert.equal(existsSync(join(outDir, 'rules', 'solo-helper.md')), true);
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

describe('exportToAntigravity — multi-agent plugin', () => {
  test('emits plugin.json, agents/, skills/, rules/, commands/, mcp_config.json, hooks.json', () => {
    const srcDir = makeMultiAgentFixture();
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-agy-plugin-out-'));
    try {
      const result = exportToAntigravity(srcDir, { outputDir: outDir });
      assert.equal(result.mode, 'plugin');

      const pluginJsonPath = join(outDir, 'plugin.json');
      assert.equal(existsSync(pluginJsonPath), true);
      const pluginJson = JSON.parse(readFileSync(pluginJsonPath, 'utf-8'));
      assert.equal(pluginJson.$schema, 'https://antigravity.google/schemas/v1/plugin.json');
      assert.equal(pluginJson.name, 'team-orchestrator');
      assert.deepEqual(pluginJson.skills, ['skills/planning']);
      assert.deepEqual(pluginJson.agents, [
        'agents/team-orchestrator.md',
        'agents/builder.md',
        'agents/planner.md',
      ]);

      const orch = parseFrontmatter(
        readFileSync(join(outDir, 'agents', 'team-orchestrator.md'), 'utf-8'),
      );
      assert.equal(orch.data.mainAgent, true);
      assert.equal(orch.data.subagent, false);
      assert.deepEqual(orch.data.agents, ['builder', 'planner']);

      const sub = parseFrontmatter(
        readFileSync(join(outDir, 'agents', 'planner.md'), 'utf-8'),
      );
      assert.equal(sub.data.mainAgent, false);
      assert.equal(sub.data.subagent, true);
      assert.deepEqual(sub.data.skills, ['../skills/planning']);

      assert.equal(existsSync(join(outDir, 'rules', 'team-orchestrator.md')), true);
      assert.equal(existsSync(join(outDir, 'rules', 'duties.md')), true);
      assert.equal(existsSync(join(outDir, 'commands', 'ship-it.md')), true);

      const mcpConfig = JSON.parse(
        readFileSync(join(outDir, 'mcp_config.json'), 'utf-8'),
      );
      assert.ok(mcpConfig.mcpServers['inline-srv']);
      assert.ok(mcpConfig.mcpServers['catalog-mcp']);
      assert.equal(mcpConfig.mcpServers['catalog-mcp'].command, 'uv');

      const hooksJson = JSON.parse(readFileSync(join(outDir, 'hooks.json'), 'utf-8'));
      assert.ok(hooksJson['pre-bash-guard'].PreToolUse);
      assert.equal(hooksJson['pre-bash-guard'].PreToolUse[0].matcher, 'run_command');
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test('exports ruby-craft-workflow fixture when present', (t) => {
    const rubyCraftDir = process.env.OPENGAP_AGENTS_DIR
      ? resolve(process.env.OPENGAP_AGENTS_DIR, 'ruby-craft-workflow')
      : resolve('..', 'opengap-agents', 'ruby-craft-workflow');
    if (!existsSync(join(rubyCraftDir, 'agent.yaml'))) {
      t.skip('ruby-craft-workflow fixture not present');
      return;
    }

    const outDir = mkdtempSync(join(tmpdir(), 'opengap-agy-ruby-craft-'));
    try {
      const result = exportToAntigravity(rubyCraftDir, { outputDir: outDir });
      assert.equal(result.mode, 'plugin');
      assert.equal(result.agentName, 'ruby-craft-workflow');

      const pluginJson = JSON.parse(readFileSync(join(outDir, 'plugin.json'), 'utf-8'));
      assert.equal(pluginJson.name, 'ruby-craft-workflow');
      assert.equal(pluginJson.agents.length, 7);

      const mcpConfig = JSON.parse(readFileSync(join(outDir, 'mcp_config.json'), 'utf-8'));
      assert.ok(mcpConfig.mcpServers['gemdb'], 'manifest mcp_servers.gemdb missing from mcp_config.json');
      assert.equal(mcpConfig.mcpServers['gemdb'].command, 'sh');

      assert.equal(existsSync(join(outDir, 'commands', 'ruby-craft-pipeline.md')), true);
      assert.equal(existsSync(join(outDir, 'rules', 'duties.md')), true);

      const lead = parseFrontmatter(
        readFileSync(join(outDir, 'agents', 'ruby-craft-workflow.md'), 'utf-8'),
      );
      assert.match(lead.body, /## Tools/);
      assert.match(lead.body, /### rubygemdb-mcp/);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

describe('exportToAntigravity — tool definitions in agent markdown', () => {
  function makeToolFixture(): string {
    const dir = mkdtempSync(join(tmpdir(), 'opengap-agy-tools-'));
    writeFileSync(
      join(dir, 'agent.yaml'),
      [
        "spec_version: '0.1.0'",
        'name: tool-lead',
        "version: '1.0.0'",
        "description: 'Lead with tool definitions'",
        'tools:',
        '  - catalog-mcp',
      ].join('\n'),
      'utf-8',
    );
    writeFileSync(join(dir, 'SOUL.md'), 'Use the declared tools.', 'utf-8');
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(
      join(dir, 'tools', 'catalog-mcp.yaml'),
      [
        'name: catalog-mcp',
        'description: Query the product catalog',
        'type: mcp',
        'command: uv',
        'input_schema:',
        '  type: object',
        '  properties:',
        '    sku:',
        '      type: string',
        '  required: [sku]',
      ].join('\n'),
      'utf-8',
    );
    writeFileSync(
      join(dir, 'tools', 'extra-undeclared.yaml'),
      "name: extra-undeclared\ndescription: Should not leak into the lead\n",
      'utf-8',
    );

    const subDir = join(dir, 'agents', 'builder');
    mkdirSync(subDir, { recursive: true });
    writeFileSync(
      join(subDir, 'agent.yaml'),
      [
        "spec_version: '0.1.0'",
        'name: builder',
        "version: '0.1.0'",
        "description: 'Builds things'",
        'tools:',
        '  - catalog-mcp',
      ].join('\n'),
      'utf-8',
    );
    writeFileSync(join(subDir, 'SOUL.md'), 'You are builder.', 'utf-8');
    return dir;
  }

  test('lead and sub-agent markdown include their declared tool definitions', () => {
    const srcDir = makeToolFixture();
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-agy-tools-out-'));
    try {
      exportToAntigravity(srcDir, { outputDir: outDir });

      const lead = parseFrontmatter(
        readFileSync(join(outDir, 'agents', 'tool-lead.md'), 'utf-8'),
      );
      assert.match(lead.body, /## Tools\n\n### catalog-mcp/);
      assert.match(lead.body, /Query the product catalog/);
      assert.match(lead.body, /```yaml\n[\s\S]*sku[\s\S]*```/);
      assert.doesNotMatch(lead.body, /extra-undeclared/, 'undeclared tools must not leak into the lead');

      const sub = parseFrontmatter(
        readFileSync(join(outDir, 'agents', 'builder.md'), 'utf-8'),
      );
      assert.match(sub.body, /### catalog-mcp/);
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  test('declared tools without a tools/*.yaml document emit no fabricated section', () => {
    const dir = mkdtempSync(join(tmpdir(), 'opengap-agy-ghosttool-'));
    writeFileSync(
      join(dir, 'agent.yaml'),
      [
        "spec_version: '0.1.0'",
        'name: ghost-tooler',
        "version: '1.0.0'",
        "description: 'Declares a tool with no document'",
        'tools:',
        '  - ghost-tool',
      ].join('\n'),
      'utf-8',
    );
    writeFileSync(join(dir, 'SOUL.md'), 'Soul.', 'utf-8');
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-agy-ghosttool-out-'));
    try {
      exportToAntigravity(dir, { outputDir: outDir });
      const lead = parseFrontmatter(
        readFileSync(join(outDir, 'agents', 'ghost-tooler.md'), 'utf-8'),
      );
      assert.doesNotMatch(lead.body, /## Tools/);
      assert.doesNotMatch(lead.body, /ghost-tool/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});

describe('exportToAntigravity — --install path resolution', () => {
  test('resolves workspace and global paths for standalone and plugin exports', () => {
    const singleDir = makeSingleAgentFixture();
    const multiDir = makeMultiAgentFixture();
    const fakeCwd = mkdtempSync(join(tmpdir(), 'opengap-agy-cwd-'));
    const fakeHome = mkdtempSync(join(tmpdir(), 'opengap-agy-home-'));
    try {
      const wsSingle = exportToAntigravity(singleDir, {
        install: 'workspace',
        cwd: fakeCwd,
      });
      assert.equal(wsSingle.outputDir, join(fakeCwd, '.agents'));
      assert.equal(existsSync(join(fakeCwd, '.agents', 'agents', 'solo-helper.md')), true);

      const glSingle = exportToAntigravity(singleDir, {
        install: 'global',
        homeDir: fakeHome,
      });
      assert.equal(glSingle.outputDir, join(fakeHome, '.gemini', 'config'));
      assert.equal(
        existsSync(join(fakeHome, '.gemini', 'config', 'agents', 'solo-helper.md')),
        true,
      );

      const wsPlugin = exportToAntigravity(multiDir, {
        install: 'workspace',
        cwd: fakeCwd,
      });
      assert.equal(
        wsPlugin.outputDir,
        join(fakeCwd, '.agents', 'plugins', 'team-orchestrator'),
      );
      assert.equal(
        existsSync(join(wsPlugin.outputDir, 'plugin.json')),
        true,
      );

      const glPlugin = exportToAntigravity(multiDir, {
        install: 'global',
        homeDir: fakeHome,
      });
      assert.equal(
        glPlugin.outputDir,
        join(fakeHome, '.gemini', 'config', 'plugins', 'team-orchestrator'),
      );
      assert.equal(
        existsSync(join(glPlugin.outputDir, 'plugin.json')),
        true,
      );
    } finally {
      rmSync(singleDir, { recursive: true, force: true });
      rmSync(multiDir, { recursive: true, force: true });
      rmSync(fakeCwd, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});

describe('CLI integration: opengap export -f antigravity', () => {
  test('export --help lists antigravity and --install, and CLI writes manifest', () => {
    const cliEntry = resolve('dist/index.js');
    const helpOut = execFileSync('node', [cliEntry, 'export', '--help'], {
      encoding: 'utf-8',
    });
    assert.match(helpOut, /antigravity/);
    assert.match(helpOut, /--install/);

    const srcDir = makeSingleAgentFixture();
    const outDir = mkdtempSync(join(tmpdir(), 'opengap-agy-cli-out-'));
    try {
      const stdout = execFileSync(
        'node',
        [cliEntry, 'export', '-f', 'antigravity', '-d', srcDir, '-o', outDir],
        { encoding: 'utf-8' },
      );
      assert.match(stdout, /Exported solo-helper \(standalone\)/);
      assert.match(stdout, /agents\/solo-helper\.md/);
      assert.equal(existsSync(join(outDir, 'agents', 'solo-helper.md')), true);
    } finally {
      rmSync(srcDir, { recursive: true, force: true });
      rmSync(outDir, { recursive: true, force: true });
    }
  });
});
