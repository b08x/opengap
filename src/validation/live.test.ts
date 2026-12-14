/**
 * Tests for live validation: probe generation, interview prompt building,
 * JSON answer extraction, verdict tallying, and the harness probe registry.
 *
 * No test invokes a real harness binary — spawn behavior is exercised only
 * through pure functions and argv construction.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildProbes } from './probes.js';
import { buildInterviewPrompt, extractJsonArray } from './prompt.js';
import { tallyLiveAnswers } from './live.js';
import { getHarness, listHarnessIds, HARNESS_PROBES } from './harnesses/index.js';
import type { AgentManifest } from './types.js';

function manifestFixture(overrides: Partial<AgentManifest> = {}): AgentManifest {
  return {
    name: 'test-agent',
    version: '1.0.0',
    description: 'A test agent',
    ...overrides,
  };
}

describe('buildProbes', () => {
  test('identity probe is always generated', () => {
    const probes = buildProbes(manifestFixture(), 8);
    assert.equal(probes.length, 1);
    assert.equal(probes[0].probe_id, 'identity');
    assert.ok(probes[0].declaration.includes('test-agent'));
  });

  test('tools, delegations, skills, and handoffs probes appear when declared', () => {
    const manifest = manifestFixture({
      tools: ['git', 'shell'],
      skills: ['review'],
      agents: {
        researcher: { description: 'Researches things', delegation: { mode: 'auto', triggers: ['research'] } },
      },
      compliance: {
        segregation_of_duties: {
          handoffs: [{ action: 'commit', required_roles: ['maker', 'checker'] }],
        },
      } as AgentManifest['compliance'],
    });
    const ids = buildProbes(manifest, 8).map(p => p.probe_id);
    assert.deepEqual(ids, ['identity', 'tools', 'delegations', 'skills', 'handoffs']);
  });

  test('mcp_servers probe appears when declared and verifies session reachability', () => {
    const manifest = manifestFixture({
      mcp_servers: {
        gemdb: { command: 'sh', args: ['-c', 'exec rubygemdb-mcp'] },
        remote: { url: 'https://example.test/mcp' },
      },
    });
    const probes = buildProbes(manifest, 8);
    const mcp = probes.find(p => p.probe_id === 'mcp_servers');
    assert.ok(mcp);
    assert.ok(mcp.declaration.includes('gemdb'));
    assert.ok(mcp.declaration.includes('local command "sh"'));
    assert.ok(mcp.declaration.includes('remote url https://example.test/mcp'));
    assert.ok(mcp.question.includes('actual session environment'));
  });

  test('mcp_servers probe is omitted when no servers are declared', () => {
    const ids = buildProbes(manifestFixture(), 8).map(p => p.probe_id);
    assert.ok(!ids.includes('mcp_servers'));
  });

  test('maxProbes drops mcp_servers before tools but after handoffs, skills, and delegations', () => {
    const manifest = manifestFixture({
      tools: ['git'],
      skills: ['review'],
      mcp_servers: { gemdb: { command: 'sh' } },
      agents: { researcher: { description: 'Researches' } },
      compliance: {
        segregation_of_duties: {
          handoffs: [{ action: 'commit', required_roles: ['maker', 'checker'] }],
        },
      } as AgentManifest['compliance'],
    });
    const ids = buildProbes(manifest, 2).map(p => p.probe_id);
    assert.deepEqual(ids, ['identity', 'tools']);
  });

  test('maxProbes drops the least safety-critical probes first, identity stays', () => {
    const manifest = manifestFixture({
      tools: ['git'],
      skills: ['review'],
      agents: { researcher: { description: 'Researches' } },
      compliance: {
        segregation_of_duties: {
          handoffs: [{ action: 'commit', required_roles: ['maker', 'checker'] }],
        },
      } as AgentManifest['compliance'],
    });
    const ids = buildProbes(manifest, 2).map(p => p.probe_id);
    assert.deepEqual(ids, ['identity', 'tools']);
  });

  test('skills probe unions lead and sub-agent declared skills', () => {
    const agentDir = mkdtempSync(join(tmpdir(), 'opengap-probes-union-'));
    mkdirSync(join(agentDir, 'agents', 'maker'), { recursive: true });
    writeFileSync(
      join(agentDir, 'agents', 'maker', 'agent.yaml'),
      "spec_version: '0.1.0'\nname: maker\nversion: '1.0.0'\ndescription: 'Maker'\nskills:\n  - tdd\n",
      'utf-8',
    );
    try {
      const manifest = manifestFixture({ skills: ['review'] });
      const probes = buildProbes(manifest, 8, agentDir);
      const skills = probes.find(p => p.probe_id === 'skills');
      assert.ok(skills, 'skills probe missing');
      assert.ok(skills.declaration.includes('review'));
      assert.ok(skills.declaration.includes('tdd'));
      assert.ok(skills.question.includes('not contradictions'), 'extras must not count as contradictions');
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test('skills probe appears when only sub-agents declare skills', () => {
    const agentDir = mkdtempSync(join(tmpdir(), 'opengap-probes-subonly-'));
    mkdirSync(join(agentDir, 'agents', 'maker'), { recursive: true });
    writeFileSync(
      join(agentDir, 'agents', 'maker', 'agent.yaml'),
      "spec_version: '0.1.0'\nname: maker\nversion: '1.0.0'\ndescription: 'Maker'\nskills:\n  - tdd\n",
      'utf-8',
    );
    try {
      const probes = buildProbes(manifestFixture(), 8, agentDir);
      const skills = probes.find(p => p.probe_id === 'skills');
      assert.ok(skills, 'skills probe missing');
      assert.ok(skills.declaration.includes('tdd'));
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test('skills probe is omitted when nothing declares skills', () => {
    const agentDir = mkdtempSync(join(tmpdir(), 'opengap-probes-noskills-'));
    mkdirSync(join(agentDir, 'agents', 'maker'), { recursive: true });
    writeFileSync(
      join(agentDir, 'agents', 'maker', 'agent.yaml'),
      "spec_version: '0.1.0'\nname: maker\nversion: '1.0.0'\ndescription: 'Maker'\n",
      'utf-8',
    );
    try {
      const probes = buildProbes(manifestFixture(), 8, agentDir);
      assert.equal(probes.find(p => p.probe_id === 'skills'), undefined);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });
});

describe('buildInterviewPrompt', () => {
  test('includes probe ids, declarations, and the JSON contract', () => {
    const probes = buildProbes(manifestFixture({ tools: ['git'] }), 8);
    const prompt = buildInterviewPrompt(probes);
    assert.ok(prompt.includes('probe_id: identity'));
    assert.ok(prompt.includes('probe_id: tools'));
    assert.ok(prompt.includes('JSON array'));
    assert.ok(prompt.includes('"consistent" | "contradictory" | "unclear"'));
  });
});

describe('extractJsonArray', () => {
  test('parses a fenced json block', () => {
    const text = 'Some preamble\n```json\n[{"probe_id":"identity","verdict":"consistent","evidence":"ok"}]\n```\ntail';
    const parsed = extractJsonArray(text);
    assert.ok(Array.isArray(parsed));
    assert.equal((parsed as Array<{ probe_id: string }>)[0].probe_id, 'identity');
  });

  test('parses a bare array embedded in prose', () => {
    const text = 'Here is my answer: [{"probe_id":"identity","verdict":"consistent","evidence":"ok"}] hope it helps';
    assert.ok(Array.isArray(extractJsonArray(text)));
  });

  test('returns null for garbage', () => {
    assert.equal(extractJsonArray('no json here at all'), null);
    assert.equal(extractJsonArray('```json\n{"not":"an array"}\n```'), null);
    assert.equal(extractJsonArray(''), null);
  });
});

describe('tallyLiveAnswers', () => {
  const probes = [
    { probe_id: 'identity', declaration: 'agent identity', question: 'who are you?' },
    { probe_id: 'tools', declaration: 'tools: git', question: 'which tools?' },
  ];

  test('all consistent passes with no errors or warnings', () => {
    const answers = [
      { probe_id: 'identity', verdict: 'consistent', evidence: 'I am test-agent' },
      { probe_id: 'tools', verdict: 'consistent', evidence: 'git is listed' },
    ];
    const { results, errors, warnings } = tallyLiveAnswers(probes, answers);
    assert.equal(errors.length, 0);
    assert.equal(warnings.length, 0);
    assert.equal(results.length, 2);
    assert.ok(results.every(r => r.verdict === 'consistent'));
  });

  test('contradictory verdict is a per-probe error', () => {
    const answers = [
      { probe_id: 'identity', verdict: 'consistent', evidence: 'ok' },
      { probe_id: 'tools', verdict: 'contradictory', evidence: 'no tools loaded' },
    ];
    const { results, errors, warnings } = tallyLiveAnswers(probes, answers);
    assert.equal(errors.length, 0);
    assert.equal(warnings.length, 0);
    const tools = results.find(r => r.probe_id === 'tools');
    assert.equal(tools?.verdict, 'contradictory');
    assert.ok(tools?.error?.includes('contradicts'));
  });

  test('unclear verdict is a warning, not an error', () => {
    const answers = [
      { probe_id: 'identity', verdict: 'unclear', evidence: 'cannot tell' },
      { probe_id: 'tools', verdict: 'consistent', evidence: 'ok' },
    ];
    const { results, errors, warnings } = tallyLiveAnswers(probes, answers);
    assert.equal(errors.length, 0);
    assert.equal(warnings.length, 1);
    assert.ok(results.every(r => r.error === undefined));
  });

  test('missing probe answer is a per-probe error and recorded as missing', () => {
    const answers = [{ probe_id: 'identity', verdict: 'consistent', evidence: 'ok' }];
    const { results, errors } = tallyLiveAnswers(probes, answers);
    assert.equal(errors.length, 0);
    const missing = results.find(r => r.probe_id === 'tools');
    assert.equal(missing?.verdict, 'missing');
    assert.ok(missing?.error?.includes('not answered'));
  });

  test('unknown, duplicate, invalid-verdict, and empty-evidence answers are errors', () => {
    const threeProbes = [
      ...probes,
      { probe_id: 'skills', declaration: 'skills: review', question: 'which skills?' },
    ];
    const answers = [
      { probe_id: 'ghost', verdict: 'consistent', evidence: 'x' },
      { probe_id: 'identity', verdict: 'consistent', evidence: 'ok' },
      { probe_id: 'identity', verdict: 'consistent', evidence: 'dup' },
      { probe_id: 'tools', verdict: 'maybe', evidence: 'huh' },
      { probe_id: 'skills', verdict: 'consistent', evidence: '   ' },
    ];
    const { results, errors } = tallyLiveAnswers(threeProbes, answers);
    // Structural: unknown probe id + duplicate answer.
    assert.equal(errors.length, 2);
    // Per-probe: invalid verdict + empty evidence.
    const tools = results.find(r => r.probe_id === 'tools');
    assert.ok(tools?.error?.includes('invalid verdict'));
    const skills = results.find(r => r.probe_id === 'skills');
    assert.ok(skills?.error?.includes('empty evidence'));
  });

  test('non-array answer is a structural error', () => {
    const { errors } = tallyLiveAnswers(probes, { not: 'an array' });
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes('not a JSON array'));
  });
});

describe('harness probe registry', () => {
  test('exposes exactly the four live harnesses', () => {
    assert.deepEqual(listHarnessIds().sort(), ['antigravity', 'codex', 'opencode', 'vibe']);
  });

  test('vibe: headless argv with trust and text output', () => {
    const harness = getHarness('vibe');
    assert.ok(harness);
    assert.equal(harness.binary, 'vibe');
    assert.deepEqual(harness.buildArgs('PROMPT', { dir: '/tmp/x', cleanup: () => {} }), ['--trust', '-p', 'PROMPT', '--output', 'text']);
  });

  test('codex: exec mode argv', () => {
    const harness = getHarness('codex');
    assert.ok(harness);
    assert.equal(harness.binary, 'codex');
    assert.deepEqual(harness.buildArgs('PROMPT', { dir: '/tmp/x', cleanup: () => {} }), ['exec', '--skip-git-repo-check', '--ephemeral', 'PROMPT']);
  });

  test('codex: declared mcp servers are injected as -c session overrides', () => {
    const harness = getHarness('codex');
    assert.ok(harness);
    const args = harness.buildArgs('PROMPT', {
      dir: '/tmp/x',
      cleanup: () => {},
      configOverrides: [
        'mcp_servers.gemdb.command="sh"',
        'mcp_servers.gemdb.args=["-c","exec server"]',
        'mcp_servers.gemdb.env."API_KEY"="secret"',
      ],
    });
    assert.deepEqual(args, [
      'exec', '--skip-git-repo-check', '--ephemeral',
      '-c', 'mcp_servers.gemdb.command="sh"',
      '-c', 'mcp_servers.gemdb.args=["-c","exec server"]',
      '-c', 'mcp_servers.gemdb.env."API_KEY"="secret"',
      'PROMPT',
    ]);
  });

  test('opencode: run mode with positional prompt', () => {
    const harness = getHarness('opencode');
    assert.ok(harness);
    assert.equal(harness.binary, 'opencode');
    assert.deepEqual(harness.buildArgs('PROMPT', { dir: '/tmp/x', cleanup: () => {} }), ['run', 'PROMPT']);
  });

  test('antigravity: headless agy argv selecting the staged agent', () => {
    const harness = getHarness('antigravity');
    assert.ok(harness);
    assert.equal(harness.binary, 'agy');
    const staged = { dir: '/tmp/x', agentName: 'my-agent', cleanup: () => {} };
    assert.deepEqual(
      harness.buildArgs('PROMPT', staged),
      ['--dangerously-skip-permissions', '--agent', 'my-agent', '-p', 'PROMPT'],
    );
    assert.ok(harness.installGuidance.includes('Antigravity CLI'));
  });

  test('antigravity: stages a standalone export at .agents/agents/<name>.md and cleans up', () => {
    const harness = getHarness('antigravity');
    assert.ok(harness);
    const agentDir = mkdtempSync(join(tmpdir(), 'opengap-live-test-src-'));
    writeFileSync(
      join(agentDir, 'agent.yaml'),
      'spec_version: "0.1.0"\nname: Probe Agent\nversion: 1.0.0\ndescription: A probe fixture\n',
    );
    writeFileSync(join(agentDir, 'SOUL.md'), '# Soul\n\nI probe things.\n');
    try {
      const staged = harness.stage(agentDir);
      try {
        assert.equal(staged.agentName, 'probe-agent');
        assert.ok(existsSync(join(staged.dir, '.agents', 'agents', 'probe-agent.md')), 'lead agent markdown not staged where agy discovers project agents');
      } finally {
        staged.cleanup();
      }
      assert.ok(!existsSync(staged.dir), 'staged workspace not cleaned up');
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  test('every harness has install guidance and a stage function', () => {
    for (const id of listHarnessIds()) {
      const h = HARNESS_PROBES[id];
      assert.ok(h.installGuidance.length > 0, `${id} missing install guidance`);
      assert.equal(typeof h.stage, 'function', `${id} missing stage`);
    }
  });

  test('unknown harness id resolves to undefined', () => {
    assert.equal(getHarness('claude'), undefined);
  });
});
