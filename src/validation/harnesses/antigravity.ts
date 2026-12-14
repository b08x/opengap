import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportToAntigravity } from '../../adapters/antigravity.js';
import type { HarnessProbe } from '../types.js';

/**
 * Antigravity CLI (agy) probe harness.
 *
 * Stages the Antigravity export into a temporary workspace via the adapter's
 * workspace install (`<workspace>/.agents/`), where agy discovers project
 * agents under `.agents/agents/`. Single-agent repos export standalone and
 * land there directly; multi-agent repos export as a plugin under
 * `.agents/plugins/<name>/`, which agy does not auto-discover, so the plugin's
 * agents/, skills/, and rules/ are flattened into `.agents/` — the relative
 * frontmatter paths (`../skills/...`, `../rules/...`) keep resolving. Workspace
 * project agents take precedence over same-named global installs, so the probe
 * always interviews the staged export.
 *
 * Runs agy's headless one-shot mode: `agy --agent <name> -p <prompt>`.
 */
export const antigravityHarness: HarnessProbe = {
  id: 'antigravity',
  binary: 'agy',
  installGuidance:
    'Install the Antigravity CLI (agy) from https://github.com/google-antigravity/antigravity-cli, then make sure the "agy" binary is on your PATH.',
  stage(agentDir) {
    const dir = mkdtempSync(join(tmpdir(), 'opengap-live-antigravity-'));
    // Workspace install writes <cwd>/.agents (standalone) or
    // <cwd>/.agents/plugins/<name> (plugin) relative to the cwd option.
    const result = exportToAntigravity(agentDir, { install: 'workspace', cwd: dir });

    if (result.mode === 'plugin') {
      const pluginDir = join(dir, '.agents', 'plugins', result.agentName);
      // agy does not auto-discover workspace plugins; flatten the plugin's
      // agents, skills, and rules into .agents/ so the lead agent resolves
      // under .agents/agents/<name>.md.
      for (const part of ['agents', 'skills', 'rules'] as const) {
        const src = join(pluginDir, part);
        if (existsSync(src)) {
          cpSync(src, join(dir, '.agents', part), { recursive: true });
        }
      }
    }

    return {
      dir,
      agentName: result.agentName,
      cleanup: () => {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      },
    };
  },
  buildArgs(prompt, staged) {
    // --dangerously-skip-permissions keeps the headless run from waiting on any
    // tool-permission prompt; the interview prompt asks for an answer only.
    const args = ['--dangerously-skip-permissions'];
    if (staged.agentName) {
      args.push('--agent', staged.agentName);
    }
    args.push('-p', prompt);
    return args;
  },
};
