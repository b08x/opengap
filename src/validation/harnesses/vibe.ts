import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportToVibe, writeVibeBundle } from '../../adapters/vibe.js';
import type { HarnessProbe } from '../types.js';

/**
 * Mistral Vibe probe harness. Stages the native Vibe workspace bundle
 * (AGENTS.md + .vibe/**) and runs the headless one-shot mode:
 * `vibe --trust -p <prompt> --output text` inside the staged directory.
 *
 * The bundle's config.toml names the lead agent as `default_agent`, but the
 * workspace layout never registers that agent with vibe (registration requires
 * installing into $VIBE_HOME), so vibe would hard-error with "Agent not found".
 * Dropping `default_agent` makes vibe use its built-in agent, which loads the
 * trusted folder's AGENTS.md — the exact probe surface live validation needs.
 */
export const vibeHarness: HarnessProbe = {
  id: 'vibe',
  binary: 'vibe',
  installGuidance:
    'Install Mistral Vibe with: npm install -g @mistralai/vibe (or see https://github.com/mistralai/vibe), then make sure the "vibe" binary is on your PATH.',
  stage(agentDir) {
    const exp = exportToVibe(agentDir);
    const dir = mkdtempSync(join(tmpdir(), 'opengap-live-vibe-'));
    writeVibeBundle(exp, dir);

    const configPath = join(dir, '.vibe', 'config.toml');
    if (existsSync(configPath)) {
      const config = readFileSync(configPath, 'utf-8')
        .split('\n')
        .filter(line => !line.trim().startsWith('default_agent'))
        .join('\n');
      writeFileSync(configPath, config, 'utf-8');
    }

    return {
      dir,
      cleanup: () => {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      },
    };
  },
  buildArgs(prompt) {
    // --trust: the staged workspace is generated from the agent's own export,
    // so trusting it is exactly the intent of live validation. Without it vibe
    // ignores the workspace's AGENTS.md and .vibe/ config entirely.
    return ['--trust', '-p', prompt, '--output', 'text'];
  },
};
