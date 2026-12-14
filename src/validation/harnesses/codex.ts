import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportToCodexBundle } from '../../adapters/codex.js';
import type { HarnessProbe } from '../types.js';

/**
 * Codex CLI probe harness. Stages the standalone Codex bundle (AGENTS.md +
 * agents/<name>.toml + skills/) into a temporary directory and runs the
 * non-interactive exec mode: `codex exec <prompt>` inside it. Codex reads
 * AGENTS.md from the working directory automatically.
 */
export const codexHarness: HarnessProbe = {
  id: 'codex',
  binary: 'codex',
  installGuidance:
    'Install Codex CLI with: npm install -g @openai/codex (or see https://github.com/openai/codex), then make sure the "codex" binary is on your PATH.',
  stage(agentDir) {
    const dir = mkdtempSync(join(tmpdir(), 'opengap-live-codex-'));
    exportToCodexBundle(agentDir, { outputDir: dir });
    return {
      dir,
      cleanup: () => {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      },
    };
  },
  buildArgs(prompt) {
    return ['exec', prompt];
  },
};
