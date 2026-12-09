import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { discoverModels, computeModelValueScore } from './model-discovery.js';

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'opengap-discovery-'));
  return Promise.resolve(fn(dir)).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

describe('model-discovery', () => {
  it('prioritizes target harness config over env vars (vibe config.toml)', async () => {
    await withTempDir(async home => {
      const vibeDir = join(home, '.vibe');
      mkdirSync(vibeDir, { recursive: true });
      writeFileSync(
        join(vibeDir, 'config.toml'),
        `active_model = "openrouter-sonnet"

[[providers]]
name = "openrouter"
api_base = "https://openrouter.ai/api/v1"
api_key_env_var = "OPENROUTER_API_KEY"

[[models]]
name = "anthropic/claude-sonnet-4"
provider = "openrouter"
alias = "openrouter-sonnet"
`,
      );

      const mockFetch = (async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('openrouter.ai')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'anthropic/claude-sonnet-4',
                  name: 'Claude Sonnet 4',
                  context_length: 200000,
                  pricing: { prompt: '0.000003' },
                  supported_parameters: ['tools', 'reasoning'],
                  architecture: { input_modalities: ['text', 'image'] },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error('offline');
      }) as typeof fetch;

      const result = await discoverModels({
        format: 'vibe',
        homeDir: home,
        cwd: home,
        env: { OPENAI_API_KEY: 'sk-test' },
        fetchFn: mockFetch,
      });

      assert.ok(result.providers.length >= 2);
      assert.equal(result.providers[0]!.source, 'target-config');
      assert.equal(result.providers[0]!.id, 'openrouter');
      assert.ok(result.models.some(m => m.id === 'anthropic/claude-sonnet-4' && m.source === 'target-config'));
      assert.ok(result.models.some(m => m.id === 'gpt-4o' && m.source === 'env'));
      assert.ok(result.checkedSources.configPaths.some(p => p.endsWith('config.toml')));
      assert.ok(result.checkedSources.envVars.includes('OPENAI_API_KEY'));
      assert.ok(result.checkedSources.localEndpoints.includes('http://127.0.0.1:11434'));
    });
  });

  it('reads codex, opencode, gemini, and claude-code target configs', async () => {
    await withTempDir(async home => {
      mkdirSync(join(home, '.codex'), { recursive: true });
      writeFileSync(join(home, '.codex', 'config.toml'), `model = "o3-mini"\nmodel_provider = "openai"\n`);

      const codexRes = await discoverModels({
        format: 'codex',
        homeDir: home,
        cwd: home,
        env: {},
        skipLocalProbe: true,
      });
      assert.equal(codexRes.models[0]?.id, 'o3-mini');
      assert.equal(codexRes.models[0]?.source, 'target-config');

      mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
      writeFileSync(
        join(home, '.config', 'opencode', 'opencode.json'),
        JSON.stringify({ model: 'anthropic/claude-sonnet-4' }),
      );
      const ocRes = await discoverModels({
        format: 'opencode',
        homeDir: home,
        cwd: home,
        env: {},
        skipLocalProbe: true,
      });
      assert.equal(ocRes.models[0]?.id, 'anthropic/claude-sonnet-4');

      mkdirSync(join(home, '.gemini'), { recursive: true });
      writeFileSync(join(home, '.gemini', 'settings.json'), JSON.stringify({ model: 'gemini-2.5-pro' }));
      const gemRes = await discoverModels({
        format: 'gemini',
        homeDir: home,
        cwd: home,
        env: {},
        skipLocalProbe: true,
      });
      assert.equal(gemRes.models[0]?.id, 'gemini-2.5-pro');

      mkdirSync(join(home, '.claude'), { recursive: true });
      writeFileSync(
        join(home, '.claude', 'settings.json'),
        JSON.stringify({ env: { ANTHROPIC_MODEL: 'claude-3-7-sonnet-20250219' } }),
      );
      const ccRes = await discoverModels({
        format: 'claude-code',
        homeDir: home,
        cwd: home,
        env: {},
        skipLocalProbe: true,
      });
      assert.equal(ccRes.models[0]?.id, 'claude-3-7-sonnet-20250219');
    });
  });

  it('ranks live OpenRouter models by context-window / prompt-price value and parses capabilities', async () => {
    await withTempDir(async home => {
      const mockFetch = (async (url: string | URL | Request) => {
        if (String(url).includes('openrouter.ai/api/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'expensive/small-ctx',
                  name: 'Expensive Small',
                  context_length: 8192,
                  pricing: { prompt: '0.000015' },
                  supported_parameters: [],
                },
                {
                  id: 'value/huge-ctx',
                  name: 'Value Huge',
                  context_length: 1000000,
                  pricing: { prompt: '0.00000015' },
                  supported_parameters: ['tools', 'reasoning', 'structured_outputs'],
                  architecture: { input_modalities: ['text', 'image'] },
                },
              ],
            }),
            { status: 200 },
          );
        }
        throw new Error('offline');
      }) as typeof fetch;

      const res = await discoverModels({
        format: 'openai',
        homeDir: home,
        cwd: home,
        env: { OPENROUTER_API_KEY: 'or-key' },
        fetchFn: mockFetch,
        skipLocalProbe: true,
      });

      assert.equal(res.models[0]?.id, 'value/huge-ctx');
      assert.deepEqual(res.models[0]?.capabilities, ['tools', 'reasoning', 'structured_outputs', 'vision']);
      assert.ok((res.models[0]?.valueScore ?? 0) > (res.models[1]?.valueScore ?? 0));
      assert.ok(computeModelValueScore(1000000, 0.15, ['tools']) > computeModelValueScore(8192, 15, []));
    });
  });

  it('falls back to curated OpenRouter catalog when network fails', async () => {
    await withTempDir(async home => {
      const failingFetch = (async () => {
        throw new Error('ECONNREFUSED');
      }) as typeof fetch;

      const res = await discoverModels({
        format: 'vibe',
        homeDir: home,
        cwd: home,
        env: { OPENROUTER_API_KEY: 'or-key' },
        fetchFn: failingFetch,
        skipLocalProbe: true,
      });

      assert.ok(res.models.length > 0);
      assert.ok(res.models.some(m => m.providerId === 'openrouter' && m.sourceLabel.includes('curated fallback')));
    });
  });

  it('discovers local Ollama models via /api/tags', async () => {
    await withTempDir(async home => {
      const mockFetch = (async (url: string | URL | Request) => {
        if (String(url).endsWith('/api/tags')) {
          return new Response(
            JSON.stringify({
              models: [{ name: 'qwen2.5-coder:32b' }, { name: 'llama3.2:latest' }],
            }),
            { status: 200 },
          );
        }
        throw new Error('not found');
      }) as typeof fetch;

      const res = await discoverModels({
        format: 'codex',
        homeDir: home,
        cwd: home,
        env: {},
        fetchFn: mockFetch,
      });

      assert.equal(res.providers.length, 1);
      assert.equal(res.providers[0]?.id, 'ollama');
      assert.equal(res.providers[0]?.source, 'local');
      assert.ok(res.models.some(m => m.id === 'qwen2.5-coder:32b'));
    });
  });

  it('returns empty providers and complete checkedSources when nothing is configured', async () => {
    await withTempDir(async home => {
      const offlineFetch = (async () => {
        throw new Error('offline');
      }) as typeof fetch;

      const res = await discoverModels({
        format: 'codex',
        homeDir: home,
        cwd: home,
        env: {},
        fetchFn: offlineFetch,
      });

      assert.equal(res.providers.length, 0);
      assert.equal(res.models.length, 0);
      assert.ok(res.checkedSources.configPaths.length > 0);
      assert.ok(res.checkedSources.envVars.length > 0);
      assert.ok(res.checkedSources.localEndpoints.length > 0);
    });
  });

  it('scopes discovered providers to those supported by codex, vibe, and antigravity harnesses', async () => {
    await withTempDir(async home => {
      const env = {
        OPENAI_API_KEY: 'sk-openai',
        ANTHROPIC_API_KEY: 'sk-anthropic',
        MISTRAL_API_KEY: 'sk-mistral',
        GEMINI_API_KEY: 'sk-gemini',
        GROQ_API_KEY: 'sk-groq',
      };

      const codexRes = await discoverModels({ format: 'codex', homeDir: home, cwd: home, env, skipLocalProbe: true });
      assert.deepEqual(codexRes.providers.map(p => p.id), ['openai']);
      assert.ok(codexRes.models.some(m => m.id === 'gpt-6.1-sol' && m.capabilities?.includes('reasoning')));

      const vibeRes = await discoverModels({ format: 'vibe', homeDir: home, cwd: home, env, skipLocalProbe: true });
      assert.ok(vibeRes.providers.some(p => p.id === 'mistral'));
      assert.ok(vibeRes.providers.some(p => p.id === 'openai'));
      assert.ok(!vibeRes.providers.some(p => p.id === 'anthropic'));
      assert.ok(vibeRes.models.some(m => m.id === 'devstral-2' && m.capabilities?.includes('tools')));

      const agRes = await discoverModels({ format: 'antigravity', homeDir: home, cwd: home, env, skipLocalProbe: true });
      assert.ok(agRes.providers.some(p => p.id === 'google'));
      assert.ok(agRes.models.some(m => m.id === 'Gemini 4 Hydrogen (High)' && m.capabilities?.includes('reasoning')));
      assert.ok(agRes.models.some(m => m.id === 'Claude Sonnet 5.5 Thinking'));
      assert.ok(agRes.models.some(m => m.id === 'GPT-OSS-120b'));
    });
  });
});
