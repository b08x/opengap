import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportToOpenCode } from '../../adapters/opencode.js';
import type { HarnessProbe } from '../types.js';

/**
 * OpenCode probe harness. Stages AGENTS.md + opencode.json (both read
 * automatically from the working directory) and runs the single-shot mode:
 * `opencode run <message>`.
 */
export const opencodeHarness: HarnessProbe = {
  id: 'opencode',
  binary: 'opencode',
  installGuidance:
    'Install OpenCode with: npm install -g opencode (or see https://opencode.ai), then make sure the "opencode" binary is on your PATH.',
  stage(agentDir) {
    const exp = exportToOpenCode(agentDir);
    const dir = mkdtempSync(join(tmpdir(), 'opengap-live-opencode-'));
    writeFileSync(join(dir, 'AGENTS.md'), exp.instructions, 'utf-8');
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify(exp.config, null, 2), 'utf-8');
    return {
      dir,
      cleanup: () => {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      },
    };
  },
  buildArgs(prompt) {
    // opencode's -p flag is NOT for prompts; the prompt is a positional message.
    return ['run', prompt];
  },
};
