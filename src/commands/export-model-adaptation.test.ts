import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const CLI_PATH = resolve('dist/index.js');

function withTempAgent(yamlContent: string, fn: (agentDir: string, homeDir: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'opengap-cli-adapt-'));
  const agentDir = join(root, 'agent');
  const homeDir = join(root, 'home');
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(join(agentDir, 'agent.yaml'), yamlContent);
  try {
    fn(agentDir, homeDir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function cleanEnv(homeDir: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: homeDir,
    OLLAMA_HOST: 'http://127.0.0.1:19999',
    ...extra,
  };
}

describe('CLI integration: opengap export model adaptation', () => {
  it('exits non-zero with checked sources when zero providers are discovered', () => {
    withTempAgent('name: demo\nversion: 1.0.0\ndescription: Demo\nmodel:\n  preferred: claude-sonnet-4\n', (agentDir, homeDir) => {
      const res = spawnSync(process.execPath, [CLI_PATH, 'export', '-f', 'codex', '-d', agentDir], {
        env: cleanEnv(homeDir),
        encoding: 'utf-8',
      });
      assert.notEqual(res.status, 0);
      const output = `${res.stdout}\n${res.stderr}`;
      assert.match(output, /No available model providers or models discovered/);
      assert.match(output, /OPENAI_API_KEY/);
      assert.match(output, /config\.toml/);
    });
  });

  it('allows system-prompt export without any discovered providers', () => {
    withTempAgent('name: demo\nversion: 1.0.0\ndescription: Demo\n', (agentDir, homeDir) => {
      const res = spawnSync(process.execPath, [CLI_PATH, 'export', '-f', 'system-prompt', '-d', agentDir], {
        env: cleanEnv(homeDir),
        encoding: 'utf-8',
      });
      assert.equal(res.status, 0);
      assert.match(res.stdout, /demo/);
    });
  });

  it('honors --model override even when zero providers are discovered and never mutates agent.yaml', () => {
    const rawYaml = 'name: demo\nversion: 1.0.0\ndescription: Demo\nmodel:\n  preferred: old-model\n';
    withTempAgent(rawYaml, (agentDir, homeDir) => {
      const res = spawnSync(
        process.execPath,
        [CLI_PATH, 'export', '-f', 'openai', '-d', agentDir, '--model', 'custom/gpt-override'],
        {
          env: cleanEnv(homeDir),
          encoding: 'utf-8',
        },
      );
      assert.equal(res.status, 0);
      assert.match(res.stdout, /model="custom\/gpt-override"/);
      assert.equal(readFileSync(join(agentDir, 'agent.yaml'), 'utf-8'), rawYaml);
    });
  });

  it('auto-adapts deterministically with --no-interactive / --yes when env provider is present', () => {
    const rawYaml = 'name: demo\nversion: 1.0.0\ndescription: Demo\nmodel:\n  preferred: unavailable-model\n';
    withTempAgent(rawYaml, (agentDir, homeDir) => {
      const res = spawnSync(
        process.execPath,
        [CLI_PATH, 'export', '-f', 'openai', '-d', agentDir, '--no-interactive'],
        {
          env: cleanEnv(homeDir, { OPENAI_API_KEY: 'sk-test-key' }),
          encoding: 'utf-8',
        },
      );
      assert.equal(res.status, 0);
      assert.match(res.stdout, /model="gpt-4o"/);
      assert.equal(readFileSync(join(agentDir, 'agent.yaml'), 'utf-8'), rawYaml);
    });
  });

  it('export --help documents --wizard, --no-interactive, --yes, and --model flags', () => {
    const res = spawnSync(process.execPath, [CLI_PATH, 'export', '--help'], {
      encoding: 'utf-8',
    });
    assert.equal(res.status, 0);
    assert.match(res.stdout, /--wizard/);
    assert.match(res.stdout, /--no-interactive/);
    assert.match(res.stdout, /--yes/);
    assert.match(res.stdout, /--model/);
  });
});
