/**
 * Phase 4 hardening tests for the Mistral Vibe story, produced by mutation
 * testing (goals/mistral-vibe-adapter/mutation-harness). Each test targets a
 * surviving mutant class that the original 104-test suite let through:
 * security-critical path guards, runner launch-contract seams, import fail-safe
 * boundaries, and TOML serializer/parser edge cases.
 *
 * Follows the fixture style of vibe.test.ts: Node built-in test runner; no
 * real vibe binary (only throwaway stub scripts in fixture tmpdirs), no
 * network, no writes outside os.tmpdir() fixture directories.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

import {
  exportToVibe,
  exportToVibeString,
  installVibeExport,
  resolveWithin,
  writeVibeBundle,
  type VibeExport,
} from './vibe.js';
import { VibeInstallConflictError } from './vibe-install.js';
import { escapeTomlString, parseToml, serializeToml } from '../utils/toml.js';
import { findVibeBinaryEnv, vibeBinaryFallbacks } from '../runners/vibe.js';
import { importFromVibe } from '../commands/import.js';

// ---------------------------------------------------------------------------
// Helpers (mirror vibe.test.ts)
// ---------------------------------------------------------------------------

const CLI = join(process.cwd(), 'dist', 'index.js');

/**
 * All fixture dirs created by this suite (VIBQA-1). Each is registered AT
 * CREATION TIME, so the after() hook below removes it even when a test
 * fails before reaching its rmFixture() call.
 */
const fixtureDirs: string[] = [];

after(() => {
  for (const dir of fixtureDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

function mkTmp(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `gitagent-vibe-hard-${name}-`));
  fixtureDirs.push(dir); // register the cleanup immediately after creation
  return dir;
}

function rmFixture(dir: string): void {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

function runCliEnv(args: string[], env: NodeJS.ProcessEnv): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf-8',
    env: { ...env, NO_COLOR: '1' },
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** Write a minimal loadable gitagent fixture and return its directory. */
function makeAgentFixture(opts: {
  name?: string;
  agentsBlock?: string;
  mcpBlock?: string;
  skills?: boolean;
  tools?: boolean;
  knowledge?: 'always' | 'never' | 'none';
  strayFiles?: boolean;
}): string {
  const dir = mkTmp('agent-src');
  const blocks = [
    `spec_version: '0.1.0'\nname: ${opts.name ?? 'hard-agent'}\nversion: '1.0.0'\ndescription: 'Hardening fixture'\n`,
    opts.agentsBlock ?? '',
    opts.mcpBlock ?? '',
  ];
  writeFileSync(join(dir, 'agent.yaml'), blocks.join(''), 'utf-8');
  if (opts.skills) {
    mkdirSync(join(dir, 'skills', 'kpi-check'), { recursive: true });
    writeFileSync(
      join(dir, 'skills', 'kpi-check', 'SKILL.md'),
      '---\nname: kpi-check\ndescription: "Check KPIs"\n---\n\nDo the checking.\n',
      'utf-8',
    );
  }
  if (opts.strayFiles) {
    // skills/ and tools/ exist but contain no exportable entries (files only)
    mkdirSync(join(dir, 'skills'), { recursive: true });
    writeFileSync(join(dir, 'skills', 'README.txt'), 'just a file\n', 'utf-8');
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(join(dir, 'tools', 'notes.txt'), 'not yaml\n', 'utf-8');
    mkdirSync(join(dir, 'knowledge'), { recursive: true });
    writeFileSync(
      join(dir, 'knowledge', 'index.yaml'),
      'documents:\n  - path: docs/optional.md\n    always_load: false\n',
      'utf-8',
    );
  }
  if (opts.tools) {
    mkdirSync(join(dir, 'tools'), { recursive: true });
    writeFileSync(
      join(dir, 'tools', 'check-tool.yaml'),
      'name: check-tool\ndescription: Runs the checks\ninput_schema:\n  type: object\n  properties: {}\n',
      'utf-8',
    );
  }
  if (opts.knowledge === 'always' || opts.knowledge === 'never') {
    mkdirSync(join(dir, 'knowledge', 'docs'), { recursive: true });
    writeFileSync(join(dir, 'knowledge', 'docs', 'policy.md'), '# Policy\n\nBe good.\n', 'utf-8');
    writeFileSync(
      join(dir, 'knowledge', 'index.yaml'),
      opts.knowledge === 'always'
        ? 'documents:\n  - path: docs/policy.md\n    always_load: true\n'
        : 'documents:\n  - path: docs/policy.md\n    always_load: false\n',
      'utf-8',
    );
  }
  return dir;
}

/** Write a .vibe source workspace fixture and return its directory. */
function makeVibeSourceFixture(opts: {
  agentsMd?: string;
  configToml?: string;
  mcpJson?: string;
  skills?: Array<{ name: string; skillMd: string }>;
  agentTomls?: Array<{ filename: string; toml: string }>;
  agentTomlDirs?: string[];
}): string {
  const dir = mkTmp('vibe-src');
  writeFileSync(join(dir, 'AGENTS.md'), opts.agentsMd ?? '# Agent\nA helpful agent.\n', 'utf-8');
  for (const skill of opts.skills ?? []) {
    mkdirSync(join(dir, '.vibe', 'skills', skill.name), { recursive: true });
    writeFileSync(join(dir, '.vibe', 'skills', skill.name, 'SKILL.md'), skill.skillMd, 'utf-8');
  }
  if (opts.configToml !== undefined) {
    mkdirSync(join(dir, '.vibe'), { recursive: true });
    writeFileSync(join(dir, '.vibe', 'config.toml'), opts.configToml, 'utf-8');
  }
  if (opts.mcpJson !== undefined) {
    mkdirSync(join(dir, '.vibe'), { recursive: true });
    writeFileSync(join(dir, '.vibe', 'mcp.json'), opts.mcpJson, 'utf-8');
  }
  for (const agent of opts.agentTomls ?? []) {
    mkdirSync(join(dir, '.vibe', 'agents'), { recursive: true });
    writeFileSync(join(dir, '.vibe', 'agents', agent.filename), agent.toml, 'utf-8');
  }
  for (const name of opts.agentTomlDirs ?? []) {
    // bizarre but legal on-disk shape: a DIRECTORY whose name ends in .toml
    mkdirSync(join(dir, '.vibe', 'agents', name), { recursive: true });
    writeFileSync(join(dir, '.vibe', 'agents', name, 'inner.txt'), 'not a toml\n', 'utf-8');
  }
  return dir;
}

function makeStubBin(name: string, script: string): string {
  const bin = mkdtempSync(join(tmpdir(), `gitagent-vibe-stub-${name}-`));
  fixtureDirs.push(bin); // register the cleanup immediately after creation
  writeFileSync(join(bin, 'vibe'), script, 'utf-8');
  chmodSync(join(bin, 'vibe'), 0o755);
  return bin;
}

const SUBAGENT_TOML = 'schemaVersion = 1\nagentType = "subagent"\n';

// ---------------------------------------------------------------------------
// TOML serializer/parser boundaries (mutation-gate kills)
// ---------------------------------------------------------------------------

describe('vibe hardening: TOML serializer boundaries (mutation kills)', () => {
  test('MH-T1: serializeToml of an empty document is the empty string', () => {
    assert.equal(serializeToml({}), '');
  });

  test('MH-T2: a space (U+0020) and "!" are NOT escaped — pin the control-char boundary', () => {
    assert.equal(escapeTomlString(' '), ' ');
    assert.equal(escapeTomlString('!'), '!');
    assert.equal(serializeToml({ a: 'x y!' }), 'a = "x y!"\n');
    // while a real control char IS escaped
    assert.equal(escapeTomlString('\u001f'), '\\u001f');
    assert.equal(serializeToml({ a: 'x\u001f' }), 'a = "x\\u001f"\n');
  });

  test('MH-T3: scalar arrays serialize with exact "[a, b]" spacing and two-space keys', () => {
    assert.equal(serializeToml({ a: ['x', 'y'] }), 'a = ["x", "y"]\n');
  });

  test('MH-T4: bare false/true values decode to real booleans (lowercase only)', () => {
    assert.equal(parseToml('flag = false\n').flag, false);
    assert.equal(parseToml('boot = true\n').boot, true);
  });

  test('MH-T5: literal strings keep "#" and a trailing comment is stripped outside quotes', () => {
    assert.deepEqual(parseToml("lit = 'x#y' # note\n"), { lit: 'x#y' });
    assert.deepEqual(parseToml("lit = 'plain'\n"), { lit: 'plain' });
  });

  test('MH-T6: a quoted value may contain "=" and needs no space after the assignment', () => {
    assert.deepEqual(parseToml('k = "a=b"\n'), { k: 'a=b' });
    // no whitespace after "=": the value starts at eq + 1 exactly
    assert.deepEqual(parseToml('k="v"\n'), { k: 'v' });
  });

  test('MH-T7: a line without "=" fails with the "Missing" assignment error', () => {
    assert.throws(() => parseToml('broken line\n'), /Missing "=" in TOML line/);
  });

  test('MH-T8: an invalid \\u escape error names the lowercase \\u prefix (width 4)', () => {
    assert.throws(() => parseToml('a = "\\uZZZZ"\n'), /\\uZZZZ/);
  });

  test('MH-T9: single-quoted literal KEYS (bare charset) decode to their inner text', () => {
    assert.deepEqual(parseToml("'name' = 1\n"), { name: 1 });
  });
});

// ---------------------------------------------------------------------------
// Adapter path guards and serialization pins (MS-02/MS-03/MS-07 surfaces)
// ---------------------------------------------------------------------------

describe('vibe hardening: resolveWithin + writeVibeBundle path guards (mutation kills)', () => {
  test('MH-A1: resolveWithin accepts inner paths and the root itself, rejects escapes', () => {
    const root = mkTmp('rw');
    assert.equal(resolveWithin(root, join('agents', 'x.toml')), join(root, 'agents', 'x.toml'));
    assert.equal(resolveWithin(root, '.'), root); // the root itself is not an escape
    assert.throws(() => resolveWithin(root, '..', ), /Refusing to write or copy outside/);
    assert.throws(() => resolveWithin(root, join('..', 'evil')), /Refusing to write or copy outside/);
    assert.throws(() => resolveWithin(root, '/etc/passwd'), /Refusing to write or copy outside/);
    rmFixture(root);
  });

  test('MH-A2: writeVibeBundle with TWO subagents succeeds (agents dir reused across iterations)', () => {
    const exp: VibeExport = {
      instructions: 'x',
      config: '',
      mcp: null,
      subagents: [
        { filename: 'alpha.toml', toml: 'name = "alpha"\n' },
        { filename: 'beta.toml', toml: 'name = "beta"\n' },
      ],
      skills: [],
    };
    const target = mkTmp('two-sub');
    writeVibeBundle(exp, target);
    assert.ok(existsSync(join(target, '.vibe', 'agents', 'alpha.toml')));
    assert.ok(existsSync(join(target, '.vibe', 'agents', 'beta.toml')));
    rmFixture(target);
  });

  test('MH-A3: an unsafe skill name aborts writeVibeBundle BEFORE any file is written', () => {
    const src = mkTmp('skillsrc');
    mkdirSync(src, { recursive: true });
    writeFileSync(join(src, 'SKILL.md'), '---\nname: evil\ndescription: x\n---\n\nbody\n', 'utf-8');
    const exp: VibeExport = {
      instructions: 'x',
      config: '',
      mcp: null,
      subagents: [],
      skills: [{ name: '../evil', sourceDir: src }],
    };
    const target = mkTmp('unsafe-skill');
    assert.throws(() => writeVibeBundle(exp, target), /Invalid skill name for Vibe export/);
    assert.deepEqual(readdirSync(target), [], 'no partial bundle may be left behind');
    rmFixture(target);
    rmFixture(src);
  });

  test('MH-A4: exactly ONE MCP server still writes mcp.json, byte-pinned at 2-space indent', () => {
    const dir = makeAgentFixture({
      mcpBlock: 'mcp_servers:\n  solo:\n    command: npx\n    args:\n      - server\n',
    });
    const exp = exportToVibe(dir);
    assert.ok(exp.mcp !== null);
    const target = mkTmp('one-mcp');
    writeVibeBundle(exp, target);
    assert.ok(existsSync(join(target, '.vibe', 'mcp.json')), 'single-server bundle must include mcp.json');
    assert.equal(
      readFileSync(join(target, '.vibe', 'mcp.json'), 'utf-8'),
      JSON.stringify({ mcpServers: exp.mcp }, null, 2) + '\n',
    );
    // and the string export renders the same 2-space JSON section
    assert.match(exportToVibeString(dir), /# === \.vibe\/mcp\.json ===\n\{\n  "mcpServers"/);
    // EX-04: a single MCP server still gets its AGENTS.md tool documentation section
    const md = exportToVibe(dir).instructions;
    assert.match(md, /## MCP Servers/);
    assert.match(md, /### solo/);
    rmFixture(target);
    rmFixture(dir);
  });

  test('MH-A5: skills summary is "(no skills to copy)" for none and lists "- <name>/" for one', () => {
    const empty = makeAgentFixture({});
    assert.match(exportToVibeString(empty), /\(no skills to copy\)/);
    const one = makeAgentFixture({ skills: true });
    assert.match(exportToVibeString(one), /- kpi-check\/ /);
    rmFixture(empty);
    rmFixture(one);
  });

  test('MH-A6: subagent TOML gains tools only for non-empty delegation triggers', () => {
    const dir = makeAgentFixture({
      agentsBlock:
        'agents:\n' +
        '  researcher:\n' +
        "    description: 'No delegation'\n" +
        '  tooler:\n' +
        "    description: 'Empty delegation'\n" +
        '    delegation:\n' +
        '      mode: readonly\n' +
        '      triggers: []\n' +
        '  single:\n' +
        "    description: 'One trigger'\n" +
        '    delegation:\n' +
        '      mode: readonly\n' +
        '      triggers:\n' +
        '        - web-search\n',
    });
    const exp = exportToVibe(dir);
    const byFile = new Map(exp.subagents.map(s => [s.filename, s.toml]));
    assert.doesNotMatch(byFile.get('researcher.toml') ?? '', /tools/, 'no delegation -> no tools key');
    assert.doesNotMatch(byFile.get('tooler.toml') ?? '', /tools/, 'empty triggers -> no tools key');
    assert.match(byFile.get('single.toml') ?? '', /tools = \["web-search"\]/, 'one trigger -> serialized');
    rmFixture(dir);
  });

  test('MH-A7: config.toml omits skill_paths when the agent has no skills', () => {
    const dir = makeAgentFixture({});
    const exp = exportToVibe(dir);
    assert.doesNotMatch(exp.config, /skill_paths/);
    assert.doesNotMatch(exp.config, /enabled_skills/);
    rmFixture(dir);
  });

  test('MH-A8: AGENTS.md sections appear exactly when their entries exist (single-entry and empty cases)', () => {
    const full = makeAgentFixture({ skills: true, tools: true, knowledge: 'always' });
    const md = exportToVibe(full).instructions;
    assert.match(md, /## Skills/);
    assert.match(md, /### kpi-check/);
    assert.match(md, /## Tools/);
    assert.match(md, /### check-tool/);
    assert.match(md, /## Knowledge/);
    rmFixture(full);

    const empty = makeAgentFixture({ strayFiles: true });
    const md2 = exportToVibe(empty).instructions;
    assert.doesNotMatch(md2, /## Skills/, 'skills dir with only files -> no section');
    assert.doesNotMatch(md2, /## Tools/, 'tools dir with only non-yaml files -> no section');
    assert.doesNotMatch(md2, /## Knowledge/, 'no always_load documents -> no section');
    rmFixture(empty);
  });
});

// ---------------------------------------------------------------------------
// Runner binary resolution + launch contract (RUN-06/07/09, MS-04/08/09)
// ---------------------------------------------------------------------------

describe('vibe hardening: binary resolution and launch contract (mutation kills)', () => {
  test('MH-R1: an executable vibe on a multi-entry PATH resolves to its exact path', () => {
    const stub = makeStubBin('path', '#!/bin/sh\nexit 0\n');
    const emptyDir = mkTmp('empty-bin');
    const resolved = findVibeBinaryEnv({ PATH: `${emptyDir}:${stub}:/usr/bin` });
    assert.equal(resolved, join(stub, 'vibe'));
    rmFixture(stub);
    rmFixture(emptyDir);
  });

  test('MH-R2: fallback locations include ~/.local/bin/vibe and the npm global bin dir', () => {
    const fbs = vibeBinaryFallbacks();
    assert.ok(fbs.length >= 2, `expected npm fallback to resolve, got: ${JSON.stringify(fbs)}`);
    assert.match(fbs[0] ?? '', /\.local\/bin\/vibe$/);
    assert.match(fbs[1] ?? '', /bin\/vibe$/, 'npm global bin dir must be searched');
  });

  test('MH-R3: empty PATH entries never resolve relative to the process cwd', () => {
    const stub = makeStubBin('other', '#!/bin/sh\nexit 0\n');
    const cwdWithVibe = mkTmp('cwd-vibe');
    writeFileSync(join(cwdWithVibe, 'vibe'), '#!/bin/sh\nexit 0\n', 'utf-8');
    chmodSync(join(cwdWithVibe, 'vibe'), 0o755);
    const originalCwd = process.cwd();
    process.chdir(cwdWithVibe);
    try {
      // leading empty PATH entry: must be skipped, resolution comes from the real dir
      const resolved = findVibeBinaryEnv({ PATH: `:${stub}` });
      assert.equal(resolved, join(stub, 'vibe'));
    } finally {
      process.chdir(originalCwd);
      rmFixture(stub);
      rmFixture(cwdWithVibe);
    }
  });
});

describe('vibe hardening: CLI launch contract via a stub vibe binary (mutation kills)', () => {
  const agentFor = (): string => makeAgentFixture({ name: 'stub-agent' });

  test('MH-R4: a launching vibe passes its exit code through, prints attribution, and cleans up', () => {
    const stub = makeStubBin('exit42', '#!/bin/sh\nexit 42\n');
    const ctlTmp = mkTmp('tmpctl4');
    const dir = agentFor();
    const r = runCliEnv(
      ['run', '-d', dir, '-a', 'vibe'],
      { ...process.env, PATH: `${stub}:${process.env.PATH ?? ''}`, TMPDIR: ctlTmp },
    );
    assert.equal(r.status, 42, `vibe exit code must pass through (stdout: ${r.stdout})`);
    assert.match(r.stdout, /Approval flags/, 'MS-09 launch attribution printed before spawn');
    assert.match(r.stdout, /Workspace: /, 'workspace path reported');
    assert.deepEqual(
      readdirSync(ctlTmp).filter(e => e.startsWith('gitagent-vibe-')),
      [],
      'RUN-09: temp workspace removed after the run',
    );
    rmFixture(dir);
    rmFixture(stub);
    rmFixture(ctlTmp);
  });

  test('MH-R5: a vibe killed by a signal (no error) ends the session with exit code 0', () => {
    const stub = makeStubBin('sigkill', '#!/bin/sh\nkill -9 $$\n');
    const ctlTmp = mkTmp('tmpctl5');
    const dir = agentFor();
    const r = runCliEnv(
      ['run', '-d', dir, '-a', 'vibe'],
      { ...process.env, PATH: `${stub}:${process.env.PATH ?? ''}`, TMPDIR: ctlTmp },
    );
    assert.equal(r.status, 0, 'signal death without a spawn error falls back to status ?? 0');
    rmFixture(dir);
    rmFixture(stub);
    rmFixture(ctlTmp);
  });

  test('MH-R6: missing vibe binary exits with code 1 exactly and leaves no workspace', () => {
    const ctlTmp = mkTmp('tmpctl6');
    const dir = agentFor();
    const r = runCliEnv(['run', '-d', dir, '-a', 'vibe'], { ...process.env, PATH: '', TMPDIR: ctlTmp });
    assert.equal(r.status, 1, 'RUN-07: exit code is exactly 1');
    assert.match(r.stdout + r.stderr, /vibe binary not found/);
    assert.deepEqual(
      readdirSync(ctlTmp).filter(e => e.startsWith('gitagent-vibe-')),
      [],
      'no partial workspace may be left behind',
    );
    rmFixture(dir);
    rmFixture(ctlTmp);
  });

  test('MH-R7: an unspawnable vibe (directory on PATH) fails with "Failed to launch" and exit 1', () => {
    const bin = mkTmp('dir-vibe');
    mkdirSync(join(bin, 'vibe'), { recursive: true });
    chmodSync(join(bin, 'vibe'), 0o755);
    const ctlTmp = mkTmp('tmpctl7');
    const dir = agentFor();
    const r = runCliEnv(
      ['run', '-d', dir, '-a', 'vibe'],
      { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, TMPDIR: ctlTmp },
    );
    assert.equal(r.status, 1, 'spawn failure must exit 1');
    assert.match(r.stdout + r.stderr, /Failed to launch vibe/);
    rmFixture(dir);
    rmFixture(bin);
    rmFixture(ctlTmp);
  });
});

// ---------------------------------------------------------------------------
// Import fail-safe boundaries (IM-04, IM-07, MS-06)
// ---------------------------------------------------------------------------

describe('vibe hardening: importFromVibe fail-safe boundaries (mutation kills)', () => {
  test('MH-I1: a hostile skill directory name (".evil") aborts the import before any write', () => {
    const src = makeVibeSourceFixture({
      configToml: 'default_agent = "import-agent"\n',
      skills: [
        { name: '.evil', skillMd: '---\nname: evil\ndescription: x\n---\n\nbody\n' },
        { name: 'ok-skill', skillMd: '---\nname: ok-skill\ndescription: x\n---\n\nbody\n' },
      ],
    });
    const target = mkTmp('imp1');
    assert.throws(() => importFromVibe(src, target), /Invalid skill name for Vibe export/);
    assert.ok(!existsSync(join(target, 'agent.yaml')), 'no partial import');
    rmFixture(src);
    rmFixture(target);
  });

  test('MH-I2: a directory named "*.toml" under .vibe/agents is skipped, not parsed', () => {
    const src = makeVibeSourceFixture({
      configToml: 'default_agent = "import-agent"\n',
      agentTomls: [{ filename: 'researcher.toml', toml: `${SUBAGENT_TOML}name = "researcher"\ndescription = "Looks things up"\n` }],
      agentTomlDirs: ['fake.toml'],
    });
    const target = mkTmp('imp2');
    importFromVibe(src, target); // must not throw
    assert.ok(existsSync(join(target, 'agents', 'researcher', 'agent.yaml')));
    rmFixture(src);
    rmFixture(target);
  });

  test('MH-I3: subagent schemaVersion/agentType mismatches abort the import', () => {
    const badVersion = makeVibeSourceFixture({
      agentTomls: [{ filename: 'bad.toml', toml: 'schemaVersion = 2\nagentType = "subagent"\nname = "x"\ndescription = "d"\n' }],
    });
    assert.throws(() => importFromVibe(badVersion, mkTmp('imp3a')), /schemaVersion/);
    rmFixture(badVersion);
    const badType = makeVibeSourceFixture({
      agentTomls: [{ filename: 'bad.toml', toml: 'schemaVersion = 1\nagentType = "lead"\nname = "x"\ndescription = "d"\n' }],
    });
    assert.throws(() => importFromVibe(badType, mkTmp('imp3b')), /agentType/);
    rmFixture(badType);
  });

  test('MH-I4: mixed-type subagent tools drop non-strings', () => {
    const src = makeVibeSourceFixture({
      agentTomls: [{
        filename: 't.toml',
        toml: `${SUBAGENT_TOML}name = "t"\ndescription = "d"\ntools = ["alpha", 2, true]\n`,
      }],
    });
    const target = mkTmp('imp4');
    importFromVibe(src, target);
    const subYaml = readFileSync(join(target, 'agents', 't', 'agent.yaml'), 'utf-8');
    assert.match(subYaml, /- alpha/);
    assert.ok(!/\n\s*- 2\b/.test(subYaml), 'numeric tool entries must be filtered');
    rmFixture(src);
    rmFixture(target);
  });

  test('MH-I5: importing into a non-existent nested target creates it', () => {
    const src = makeVibeSourceFixture({ configToml: 'default_agent = "nest-agent"\n' });
    const base = mkTmp('imp5');
    const target = join(base, 'a', 'b', 'c');
    importFromVibe(src, target);
    assert.ok(existsSync(join(target, 'agent.yaml')));
    rmFixture(src);
    rmFixture(base);
  });

  test('MH-I6: no skills -> no skills key; one MCP server -> mcp_servers written; empty -> omitted', () => {
    const minimal = makeVibeSourceFixture({ configToml: 'default_agent = "min-agent"\n' });
    const t1 = mkTmp('imp6a');
    importFromVibe(minimal, t1);
    const y1 = readFileSync(join(t1, 'agent.yaml'), 'utf-8');
    assert.doesNotMatch(y1, /^skills:/m, 'no skills -> skills key omitted');
    assert.doesNotMatch(y1, /mcp_servers/, 'no mcp.json -> mcp_servers omitted');
    rmFixture(minimal);
    rmFixture(t1);

    const solo = makeVibeSourceFixture({
      configToml: 'default_agent = "solo-agent"\n',
      mcpJson: '{"mcpServers":{"solo":{"command":"npx"}}}',
    });
    const t2 = mkTmp('imp6b');
    importFromVibe(solo, t2);
    assert.match(readFileSync(join(t2, 'agent.yaml'), 'utf-8'), /mcp_servers:/);
    rmFixture(solo);
    rmFixture(t2);

    const none = makeVibeSourceFixture({
      configToml: 'default_agent = "none-agent"\n',
      mcpJson: '{"mcpServers":{}}',
    });
    const t3 = mkTmp('imp6c');
    importFromVibe(none, t3);
    assert.doesNotMatch(readFileSync(join(t3, 'agent.yaml'), 'utf-8'), /mcp_servers:/);
    rmFixture(none);
    rmFixture(t3);
  });

  test('MH-I7: re-importing into the same target (agents/ already present) succeeds', () => {
    const src = makeVibeSourceFixture({
      configToml: 'default_agent = "reimp-agent"\n',
      agentTomls: [{ filename: 'researcher.toml', toml: `${SUBAGENT_TOML}name = "researcher"\ndescription = "d"\n` }],
    });
    const target = mkTmp('imp7');
    importFromVibe(src, target);
    assert.doesNotThrow(() => importFromVibe(src, target), 'second import over an existing agents/ dir must not fail');
    assert.ok(existsSync(join(target, 'agents', 'researcher', 'agent.yaml')));
    rmFixture(src);
    rmFixture(target);
  });

  test('MH-I8: empty subagent tools [] is omitted; a single tool is written', () => {
    const emptyTools = makeVibeSourceFixture({
      agentTomls: [{ filename: 't.toml', toml: `${SUBAGENT_TOML}name = "t"\ndescription = "d"\ntools = []\n` }],
    });
    const t1 = mkTmp('imp8a');
    importFromVibe(emptyTools, t1);
    assert.doesNotMatch(
      readFileSync(join(t1, 'agents', 't', 'agent.yaml'), 'utf-8'),
      /tools:/,
      'empty tools list is omitted',
    );
    rmFixture(emptyTools);
    rmFixture(t1);

    const oneTool = makeVibeSourceFixture({
      agentTomls: [{ filename: 't.toml', toml: `${SUBAGENT_TOML}name = "t"\ndescription = "d"\ntools = ["x"]\n` }],
    });
    const t2 = mkTmp('imp8b');
    importFromVibe(oneTool, t2);
    assert.match(readFileSync(join(t2, 'agents', 't', 'agent.yaml'), 'utf-8'), /tools:/);
    rmFixture(oneTool);
    rmFixture(t2);
  });
});

describe('vibe hardening: native home install conflicts, symlinks, and rollback (Fact 7)', () => {
  function makeSkillAgent(name: string, skillBody: string): string {
    const dir = mkTmp('native-src');
    writeFileSync(
      join(dir, 'agent.yaml'),
      `spec_version: '0.1.0'\nname: ${name}\nversion: '1.0.0'\ndescription: 'Native test agent'\n`,
      'utf-8',
    );
    writeFileSync(join(dir, 'SOUL.md'), `# ${name}\n\nInitial soul.\n`, 'utf-8');
    mkdirSync(join(dir, 'skills', 'check', 'refs'), { recursive: true });
    writeFileSync(
      join(dir, 'skills', 'check', 'SKILL.md'),
      `---\nname: check\ndescription: 'Check skill'\n---\n\n${skillBody}\n`,
      'utf-8',
    );
    writeFileSync(join(dir, 'skills', 'check', 'refs', 'note.md'), 'Original note\n', 'utf-8');
    return dir;
  }

  test('idempotence: repeating identical export succeeds, skips unchanged files, and preserves unrelated files', () => {
    const src = makeSkillAgent('idem-agent', 'Run check');
    const vibeHome = mkTmp('vibe-idem');
    mkdirSync(join(vibeHome, 'agents'), { recursive: true });
    writeFileSync(join(vibeHome, 'agents', 'unrelated.toml'), 'display_name = "Keep"\n', 'utf-8');

    const first = installVibeExport(src, { vibeHome });
    assert.ok(first.written.length > 0);
    assert.equal(first.overwritten.length, 0);

    const second = installVibeExport(src, { vibeHome });
    assert.equal(second.written.length, 0);
    assert.equal(second.overwritten.length, 0);
    assert.equal(second.skippedIdentical.length, first.written.length);
    assert.equal(readFileSync(join(vibeHome, 'agents', 'unrelated.toml'), 'utf-8'), 'display_name = "Keep"\n');
    rmFixture(src);
  });

  test('late conflict aborts with zero writes when a nested skill file differs', () => {
    const src = makeSkillAgent('conflict-agent', 'Run check');
    const vibeHome = mkTmp('vibe-conflict');
    const nestedRel = join('plugins', 'conflict-agent', 'skills', 'check', 'refs', 'note.md');
    mkdirSync(join(vibeHome, 'plugins', 'conflict-agent', 'skills', 'check', 'refs'), { recursive: true });
    writeFileSync(join(vibeHome, nestedRel), 'Locally modified note\n', 'utf-8');

    assert.throws(
      () => installVibeExport(src, { vibeHome }),
      (err: unknown) => {
        assert.ok(err instanceof VibeInstallConflictError);
        assert.equal(err.conflicts.length, 1);
        assert.equal(err.conflicts[0].relPath, nestedRel);
        assert.equal(err.conflicts[0].reason, 'content-differs');
        return true;
      },
    );
    // Zero writes: companion lead & plugin.json must NOT have been created
    assert.ok(!existsSync(join(vibeHome, 'agents', 'conflict-agent.toml')));
    assert.ok(!existsSync(join(vibeHome, 'plugins', 'conflict-agent', 'plugin.json')));
    assert.equal(readFileSync(join(vibeHome, nestedRel), 'utf-8'), 'Locally modified note\n');
    rmFixture(src);
  });

  test('file/directory collision is detected during preflight with zero writes', () => {
    const src = makeSkillAgent('collision-agent', 'Run check');
    const vibeHome = mkTmp('vibe-collision');
    // Create a file where the directory "agents" needs to be
    writeFileSync(join(vibeHome, 'agents'), 'not a directory', 'utf-8');

    assert.throws(
      () => installVibeExport(src, { vibeHome }),
      (err: unknown) => {
        assert.ok(err instanceof VibeInstallConflictError);
        assert.ok(err.conflicts.some((c) => c.reason === 'file-dir-collision'));
        return true;
      },
    );
    assert.ok(!existsSync(join(vibeHome, 'plugins')));
    rmFixture(src);
  });

  test('explicit --force overwrites differing files while preserving unrelated files', () => {
    const src = makeSkillAgent('force-agent', 'V1 body');
    const vibeHome = mkTmp('vibe-force');
    mkdirSync(join(vibeHome, 'prompts'), { recursive: true });
    writeFileSync(join(vibeHome, 'prompts', 'other.md'), 'Keep me\n', 'utf-8');

    installVibeExport(src, { vibeHome });
    writeFileSync(join(src, 'SOUL.md'), '# force-agent\n\nUpdated soul.\n', 'utf-8');

    assert.throws(() => installVibeExport(src, { vibeHome }), VibeInstallConflictError);

    const forced = installVibeExport(src, { vibeHome, force: true });
    assert.ok(forced.overwritten.includes(join('prompts', 'force-agent.md')));
    assert.match(readFileSync(join(vibeHome, 'prompts', 'force-agent.md'), 'utf-8'), /Updated soul/);
    assert.equal(readFileSync(join(vibeHome, 'prompts', 'other.md'), 'utf-8'), 'Keep me\n');
    rmFixture(src);
  });

  test('symlink containment refuses symlinked vibeHome, symlinked destination, and symlinked source skill files', () => {
    const src = makeSkillAgent('sym-agent', 'Body');
    const outside = mkTmp('outside');

    // 1. Symlinked destination inside vibeHome
    const vibeHome1 = mkTmp('vibe-sym1');
    mkdirSync(join(vibeHome1, 'agents'), { recursive: true });
    symlinkSync(join(outside, 'escape.toml'), join(vibeHome1, 'agents', 'sym-agent.toml'));
    assert.throws(() => installVibeExport(src, { vibeHome: vibeHome1 }), /symlink/i);
    assert.ok(!existsSync(join(outside, 'escape.toml')));

    // 2. Symlinked vibeHome itself
    const vibeHome2 = join(mkTmp('vibe-sym2-parent'), 'link-home');
    symlinkSync(outside, vibeHome2);
    assert.throws(() => installVibeExport(src, { vibeHome: vibeHome2 }), /symlink/i);

    // 3. Symlink inside source skill tree
    const srcSym = makeSkillAgent('sym-src', 'Body');
    writeFileSync(join(outside, 'secret.txt'), 'secret', 'utf-8');
    symlinkSync(join(outside, 'secret.txt'), join(srcSym, 'skills', 'check', 'leak.txt'));
    const vibeHome3 = mkTmp('vibe-sym3');
    assert.throws(() => installVibeExport(srcSym, { vibeHome: vibeHome3 }), /symlink/i);

    rmFixture(src);
    rmFixture(srcSym);
  });

  test('recovery from a mid-install write failure rolls back new and overwritten files', () => {
    const src = makeSkillAgent('rollback-agent', 'Body');
    const vibeHome = mkTmp('vibe-rollback');
    installVibeExport(src, { vibeHome });

    // Mutate SOUL.md and SKILL.md so multiple files will be overwritten with force: true
    writeFileSync(join(src, 'SOUL.md'), '# rollback-agent\n\nMutated soul.\n', 'utf-8');
    writeFileSync(
      join(src, 'skills', 'check', 'SKILL.md'),
      "---\nname: check\ndescription: 'Check skill'\n---\n\nMutated body\n",
      'utf-8',
    );
    const originalPrompt = readFileSync(join(vibeHome, 'prompts', 'rollback-agent.md'), 'utf-8');
    const originalSkill = readFileSync(
      join(vibeHome, 'plugins', 'rollback-agent', 'skills', 'check', 'SKILL.md'),
      'utf-8',
    );

    let count = 0;
    assert.throws(
      () =>
        installVibeExport(src, {
          vibeHome,
          force: true,
          writeFileFn: (destPath, content) => {
            count++;
            if (count === 2) throw new Error('Simulated disk failure');
            writeFileSync(destPath, content);
          },
        }),
      /Simulated disk failure/,
    );

    // Both files must be restored to their exact pre-install bytes
    assert.equal(readFileSync(join(vibeHome, 'prompts', 'rollback-agent.md'), 'utf-8'), originalPrompt);
    assert.equal(
      readFileSync(join(vibeHome, 'plugins', 'rollback-agent', 'skills', 'check', 'SKILL.md'), 'utf-8'),
      originalSkill,
    );
    rmFixture(src);
  });

  test('duplicate destination name (child colliding with lead) is rejected before writes', () => {
    const dir = mkTmp('dup-agent');
    writeFileSync(
      join(dir, 'agent.yaml'),
      [
        "spec_version: '0.1.0'",
        'name: worker',
        "version: '1.0.0'",
        "description: 'Lead'",
        'agents:',
        '  worker:',
        "    description: 'Duplicate child'",
      ].join('\n') + '\n',
      'utf-8',
    );
    const vibeHome = mkTmp('vibe-dup');
    assert.throws(() => installVibeExport(dir, { vibeHome }), /Duplicate agent name/);
    assert.ok(!existsSync(join(vibeHome, 'agents')));
    rmFixture(dir);
  });
});
