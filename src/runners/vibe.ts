/**
 * Mistral Vibe runner.
 *
 * Stages an isolated temporary workspace (AGENTS.md + .vibe/** + copied hooks),
 * then spawns the `vibe` CLI inside it:
 *
 *   - compliance supervision mapping (OQ-4): manifest
 *     compliance.supervision.human_in_the_loop "none" -> --auto-approve,
 *     "conditional"|"advisory" -> --smart-approve, "always"/absent -> default.
 *     VibeRunOptions carries internal booleans purely for testability — the
 *     CLI adds no new flags.
 *   - binary resolution (OQ-2): PATH lookup first, then
 *     ~/.local/bin/vibe and the npm global prefix bin dir; friendly install
 *     guidance when missing (RUN-07).
 *   - execFile-style argv (MS-04): never shell:true; prompt/agent name are
 *     single argv entries; approval flags come only from a fixed mapping.
 *   - random temp workspace, fail-safe on collision (MS-08), attributable
 *     launch output (MS-09), best-effort cleanup (RUN-09).
 */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { exportToVibe, writeVibeBundle, type VibeExport } from '../adapters/vibe.js';
import type { AgentManifest } from '../utils/loader.js';
import { error, info } from '../utils/format.js';

export interface VibeRunOptions {
  prompt?: string;
  workspace?: string;
  /** Internal testability seam — the CLI derives flags from the manifest only. */
  autoApprove?: boolean;
  /** Internal testability seam — the CLI derives flags from the manifest only. */
  smartApprove?: boolean;
}

export const VIBE_INSTALL_GUIDANCE = 'Install Mistral Vibe with: npm install -g @mistralai/vibe ' +
  '(or see https://github.com/mistralai/vibe for other installation methods), ' +
  'then make sure the "vibe" binary is on your PATH.';

// ---------------------------------------------------------------------------
// Compliance supervision -> approval flags (RUN-02..RUN-05; MS-04)
// ---------------------------------------------------------------------------

/**
 * Fixed enumerated mapping (OQ-4). Never interpolates user strings:
 * "none" -> --auto-approve, "conditional"|"advisory" -> --smart-approve,
 * "always" (or absent) -> vibe defaults. Explicit run options win over the
 * manifest (RUN-05) — visible in the reported launch flags (MS-09).
 */
export function resolveApprovalFlags(
  humanInTheLoop: string | undefined,
  options?: { autoApprove?: boolean; smartApprove?: boolean },
): string[] {
  if (options?.autoApprove) return ['--auto-approve'];
  if (options?.smartApprove) return ['--smart-approve'];
  if (humanInTheLoop === 'none') return ['--auto-approve'];
  if (humanInTheLoop === 'conditional' || humanInTheLoop === 'advisory') return ['--smart-approve'];
  return [];
}

/**
 * Build the vibe CLI argv: execFile-style entries only (MS-04). With a prompt
 * the session is single-shot ("-p <prompt> --agent <default agent>"); without
 * a prompt vibe starts an interactive session (RUN-06).
 */
export function buildVibeArgs(
  prompt: string | undefined,
  agentName: string,
  approvalFlags: string[],
): string[] {
  const args = [...approvalFlags];
  if (prompt !== undefined && prompt !== '') {
    args.push('-p', prompt, '--agent', agentName);
  }
  return args;
}

// ---------------------------------------------------------------------------
// Binary resolution (OQ-2, RUN-07, MS-05)
// ---------------------------------------------------------------------------

/** Probe whether a path exists and is executable. */
function isExecutable(candidatePath: string): boolean {
  try {
    accessSync(candidatePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Standard OS PATH lookup without spawning anything (MS-05: no downloads). */
function whichOnPath(binaryName: string, env: NodeJS.ProcessEnv): string | null {
  const delimiter = process.platform === 'win32' ? ';' : ':';
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (dir === '') continue;
    const candidate = join(dir, binaryName);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

let cachedNpmGlobalBin: string | null | undefined;

/** npm global prefix bin directory (null when npm is unavailable). */
function npmGlobalBinDir(): string | null {
  if (cachedNpmGlobalBin !== undefined) return cachedNpmGlobalBin;
  const result = spawnSync('npm', ['prefix', '-g'], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
  cachedNpmGlobalBin = result.status === 0 && result.stdout ? join(result.stdout.trim(), 'bin') : null;
  return cachedNpmGlobalBin;
}

/** Fallback search locations for the vibe binary, in order (OQ-2). */
export function vibeBinaryFallbacks(): string[] {
  const candidates = [join(homedir(), '.local', 'bin', 'vibe')];
  const npmDir = npmGlobalBinDir();
  if (npmDir !== null) candidates.push(join(npmDir, 'vibe'));
  return candidates;
}

/**
 * Resolve the vibe binary: PATH lookup first, then fallback candidates.
 * Returns the resolved path or null; never downloads or falls back to
 * interpreted code (RUN-07, MS-05).
 */
export function findVibeBinaryEnv(env: NodeJS.ProcessEnv): string | null {
  const onPath = whichOnPath('vibe', env);
  if (onPath !== null) return onPath;
  for (const candidate of vibeBinaryFallbacks()) {
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Message shown when the vibe binary cannot be found (RUN-07). */
export function buildMissingVibeBinaryMessage(): string {
  return [
    'vibe binary not found: gitagent looked for "vibe" on your PATH, and at ' +
      vibeBinaryFallbacks().join(', ') + '.',
    VIBE_INSTALL_GUIDANCE,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Temp workspace (RUN-01, MS-08, RUN-09)
// ---------------------------------------------------------------------------

/**
 * Create gitagent-vibe-<random-bytes> under `parent`. The random hex suffix
 * makes predictions and concurrent collisions negligible; a pre-existing
 * identical path fails safely instead of being followed (MS-08).
 */
export function createVibeWorkspace(parent: string = tmpdir()): string {
  return createVibeWorkspaceAt(join(parent, `gitagent-vibe-${randomBytes(8).toString('hex')}`));
}

/**
 * Create the workspace at an exact path, failing safely when the path already
 * exists (e.g. a pre-created symlink) instead of following or reusing it
 * (MS-08). Exported for deterministic collision testing.
 */
export function createVibeWorkspaceAt(dir: string): string {
  if (existsSync(dir)) {
    throw new Error(`Refusing to use pre-existing path for the vibe workspace: ${dir}`);
  }
  mkdirSync(dir); // deliberately not recursive: fail loudly on collision/race
  return dir;
}

/** Best-effort cleanup; never throws so it cannot mask the CLI exit code (RUN-09). */
export function cleanupVibeWorkspace(workspaceDir: string): void {
  try {
    rmSync(workspaceDir, { recursive: true, force: true });
  } catch { /* best-effort */ }
}

/**
 * Stage the isolated vibe workspace: write the exported bundle and copy the
 * agent's hooks/ directory when present (RUN-01).
 */
export function prepareVibeWorkspace(agentDir: string, exp: VibeExport): string {
  const workspaceDir = createVibeWorkspace();
  writeVibeBundle(exp, workspaceDir);
  copyVibeHooks(agentDir, workspaceDir);
  return workspaceDir;
}

function copyVibeHooks(agentDir: string, workspaceDir: string): void {
  const hooksDir = join(resolve(agentDir), 'hooks');
  if (!existsSync(hooksDir)) return;
  cpSync(hooksDir, join(workspaceDir, 'hooks'), { recursive: true });
}

// ---------------------------------------------------------------------------
// Launch attribution (MS-09)
// ---------------------------------------------------------------------------

/** Attributable launch trace: printed before spawn (MS-09). */
export function describeVibeLaunch(details: {
  workspaceDir: string;
  approvalFlags: string[];
  model?: string;
  adapter: string;
}): string[] {
  const flags = details.approvalFlags.length > 0 ? details.approvalFlags.join(' ') : '(vibe defaults)';
  const lines = [
    `Workspace: ${details.workspaceDir}`,
    `Approval flags: ${flags}`,
    `Adapter: ${details.adapter}`,
  ];
  if (details.model) lines.push(`Model: ${details.model}`);
  return lines;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Run a gitagent agent using the Mistral Vibe CLI. */
export function runWithVibe(agentDir: string, manifest: AgentManifest, options: VibeRunOptions = {}): void {
  reportIgnoredWorkspaceOption(options.workspace);
  const approvalFlags = resolveApprovalFlags(manifest.compliance?.supervision?.human_in_the_loop, options);
  const binary = requireVibeBinary(process.env);
  launchPreparedWorkspace(agentDir, manifest, options, approvalFlags, binary);
}

function reportIgnoredWorkspaceOption(workspace: string | undefined): void {
  if (workspace) {
    info('--workspace is not applied to the vibe adapter because it runs from a prepared temporary workspace (AGENTS.md + .vibe/) that is authoritative.'); // OQ-8
  }
}

/** Resolve the vibe binary or exit with install guidance BEFORE any workspace is created (RUN-07). */
function requireVibeBinary(env: NodeJS.ProcessEnv): string {
  const binary = findVibeBinaryEnv(env);
  if (binary === null) {
    error(buildMissingVibeBinaryMessage()); // names the binary + guidance (RUN-07)
    process.exit(1); // before any workspace is created or process spawned
  }
  return binary;
}

function launchPreparedWorkspace(
  agentDir: string,
  manifest: AgentManifest,
  options: VibeRunOptions,
  approvalFlags: string[],
  binary: string,
): void {
  const exp = exportToVibe(agentDir);
  const workspaceDir = prepareVibeWorkspace(agentDir, exp); // RUN-01, MS-08
  reportVibeLaunch(manifest, workspaceDir, approvalFlags);
  const result = spawnVibe(binary, manifest, options, workspaceDir, approvalFlags);
  cleanupVibeWorkspace(workspaceDir); // RUN-09: best-effort, before exit
  exitOnVibeSpawnError(result);
  process.exit(result.status ?? 0);
}

function reportVibeLaunch(manifest: AgentManifest, workspaceDir: string, approvalFlags: string[]): void {
  for (const line of describeVibeLaunch({
    workspaceDir,
    approvalFlags,
    model: manifest.model?.preferred,
    adapter: 'vibe',
  })) {
    info(line); // MS-09: printed before spawn
  }
}

function spawnVibe(
  binary: string,
  manifest: AgentManifest,
  options: VibeRunOptions,
  workspaceDir: string,
  approvalFlags: string[],
) {
  const args = buildVibeArgs(options.prompt, manifest.name, approvalFlags);
  info(`Launching vibe agent "${manifest.name}"...`);
  if (!options.prompt) {
    info('Starting interactive mode. Type your messages to chat.'); // RUN-06
  }
  return spawnSync(binary, args, {
    stdio: 'inherit',
    cwd: workspaceDir,
    env: { ...process.env },
    // no `shell` — execFile-style argv only (MS-04)
  });
}

/** A failed spawn must not fall through to the exit-code report (RUN-09 follow-up). */
function exitOnVibeSpawnError(result: ReturnType<typeof spawnSync>): void {
  if (result.error) {
    error(`Failed to launch vibe: ${result.error.message}`);
    process.exit(1);
  }
}
