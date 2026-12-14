import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportToCodex, exportToCodexBundle } from '../../adapters/codex.js';
import { loadAgentManifest } from '../../utils/loader.js';
import type { AgentManifest, HarnessProbe } from '../types.js';

/**
 * Serialize a value for codex's `-c key=value` override: the value part is
 * parsed as TOML, and JSON string/array syntax is TOML-compatible.
 */
function tomlValue(value: string | string[]): string {
  return JSON.stringify(value);
}

/**
 * Build one `-c mcp_servers.<name>.<key>=<value>` override per declared field.
 * Codex merges these session overrides at load time and never persists them,
 * so the declared MCP servers become reachable for the probe session without
 * touching the user's $CODEX_HOME config.
 */
function mcpConfigOverrides(manifest: AgentManifest): string[] {
  const overrides: string[] = [];
  for (const [name, def] of Object.entries(manifest.mcp_servers ?? {})) {
    const key = `mcp_servers.${name}`;
    if (def.command) overrides.push(`${key}.command=${tomlValue(def.command)}`);
    if (def.args) overrides.push(`${key}.args=${tomlValue(def.args)}`);
    if (def.env) {
      for (const [envKey, envValue] of Object.entries(def.env)) {
        overrides.push(`${key}.env."${envKey}"=${tomlValue(envValue)}`);
      }
    }
    if (def.url) overrides.push(`${key}.url=${tomlValue(def.url)}`);
  }
  return overrides;
}

/**
 * Codex CLI probe harness. Stages the Codex export bundle into a temporary
 * directory and runs the non-interactive exec mode: `codex exec <prompt>`
 * inside it. Codex reads AGENTS.md from the working directory automatically.
 *
 * Multi-agent repos export in plugin mode (`.codex-plugin/`, `.codex/agents/`,
 * `skills/`, `.mcp.json`) and carry no AGENTS.md — but codex only auto-loads
 * project instructions from AGENTS.md, so without it the interview would run
 * against the user's global instructions and every probe would misfire. The
 * staged workspace therefore always gets an AGENTS.md built from the agent's
 * own export.
 *
 * Codex does not read project-scope `.mcp.json` (that is a Claude Code
 * convention); its MCP servers come from config. Declared servers are injected
 * as one-shot `-c mcp_servers.<name>.*` overrides so the mcp_servers probe can
 * actually verify reachability.
 */
export const codexHarness: HarnessProbe = {
  id: 'codex',
  binary: 'codex',
  installGuidance:
    'Install Codex CLI with: npm install -g @openai/codex (or see https://github.com/openai/codex), then make sure the "codex" binary is on your PATH.',
  stage(agentDir) {
    const dir = mkdtempSync(join(tmpdir(), 'opengap-live-codex-'));
    exportToCodexBundle(agentDir, { outputDir: dir });
    if (!existsSync(join(dir, 'AGENTS.md'))) {
      writeFileSync(join(dir, 'AGENTS.md'), exportToCodex(agentDir).instructions, 'utf-8');
    }
    const overrides = mcpConfigOverrides(loadAgentManifest(agentDir));
    // Codex truncates project instructions at project_doc_max_bytes (default
    // 32 KiB), and the exported AGENTS.md easily exceeds that. Raise the
    // session budget so the interview actually sees the whole instruction
    // surface (plus headroom for the user's global AGENTS.md).
    const agentsMdBytes = statSync(join(dir, 'AGENTS.md')).size;
    overrides.push(`project_doc_max_bytes=${agentsMdBytes + 64 * 1024}`);
    return {
      dir,
      configOverrides: overrides,
      cleanup: () => {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      },
    };
  },
  buildArgs(prompt, staged) {
    // The staged workspace is a fresh temp directory: never a git repository
    // and never previously trusted by Codex, so `exec` needs
    // --skip-git-repo-check or it exits with "Not inside a trusted directory".
    // --ephemeral keeps the throwaway probe session out of $CODEX_HOME.
    const args = ['exec', '--skip-git-repo-check', '--ephemeral'];
    for (const override of staged.configOverrides ?? []) {
      args.push('-c', override);
    }
    args.push(prompt);
    return args;
  },
};
