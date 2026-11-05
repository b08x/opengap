import { resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentManifest, loadAgentManifest, agentDirExists } from '../utils/loader.js';
import { resolveRepo, ResolveRepoOptions } from '../utils/git-cache.js';
import { exportToSystemPrompt } from '../adapters/system-prompt.js';
import { runWithClaude } from './claude.js';
import { runWithOpenAI } from './openai.js';
import { runWithCrewAI } from './crewai.js';
import { runWithOpenClaw } from './openclaw.js';
import { runWithNanobot } from './nanobot.js';
import { runWithLyzr } from './lyzr.js';
import { runWithGitHub } from './github.js';
import { runWithOpenCode } from './opencode.js';
import { runWithVibe } from './vibe.js';
import { error, info, success, label, heading, divider, warn } from '../utils/format.js';

export interface GitRunOptions {
  repo: string;
  branch?: string;
  refresh?: boolean;
  noCache?: boolean;
  adapter?: string;
  prompt?: string;
  workspace?: string;
}

/**
 * Clone a git repo containing a gitagent agent and run it with the
 * adapter specified in agent.yaml (or overridden via --adapter).
 *
 * This is the "one-command" runner:
 *   gitagent run -a git -r https://github.com/user/agent -p "Hello"
 *
 * It resolves the repo, reads agent.yaml to detect the best adapter,
 * then delegates to the appropriate runner.
 */
export async function runWithGit(
  repoUrl: string,
  options: GitRunOptions,
): Promise<void> {
  heading('Git Runner');
  label('Repository', repoUrl);
  label('Branch', options.branch ?? 'main');

  // Clone / resolve from cache
  let agentDir: string;
  let cleanup: (() => void) | undefined;

  try {
    const result = resolveRepo(repoUrl, {
      branch: options.branch,
      refresh: options.refresh,
      noCache: options.noCache,
    });
    agentDir = result.dir;
    cleanup = result.cleanup;
    success(`Resolved to ${agentDir}`);
  } catch (e) {
    error(`Failed to clone repository: ${(e as Error).message}`);
    process.exit(1);
  }

  // Validate
  if (!agentDirExists(agentDir)) {
    error(`No agent.yaml found in ${agentDir}`);
    if (cleanup) cleanup();
    process.exit(1);
  }

  let manifest: AgentManifest;
  try {
    manifest = loadAgentManifest(agentDir);
  } catch (e) {
    error(`Failed to load manifest: ${(e as Error).message}`);
    if (cleanup) cleanup();
    process.exit(1);
  }

  // Detect adapter: explicit override > .gitagent_adapter file > model-based detection > claude
  const adapter = options.adapter ?? detectAdapter(agentDir, manifest);

  divider();
  heading(`Running: ${manifest.name} v${manifest.version}`);
  label('Description', manifest.description);
  if (manifest.model?.preferred) {
    label('Model', manifest.model.preferred);
  }
  label('Adapter', adapter);
  if (options.workspace) {
    label('Workspace', resolve(options.workspace));
  }
  divider();

  try {
    switch (adapter) {
      case 'claude':
        runWithClaude(agentDir, manifest, { prompt: options.prompt, workspace: options.workspace });
        break;
      case 'openai':
        runWithOpenAI(agentDir, manifest, { workspace: options.workspace });
        break;
      case 'crewai':
        runWithCrewAI(agentDir, manifest, { workspace: options.workspace });
        break;
      case 'openclaw':
        runWithOpenClaw(agentDir, manifest, { prompt: options.prompt, workspace: options.workspace });
        break;
      case 'nanobot':
        runWithNanobot(agentDir, manifest, { prompt: options.prompt, workspace: options.workspace });
        break;
      case 'opencode':
        runWithOpenCode(agentDir, manifest, { prompt: options.prompt, workspace: options.workspace });
        break;
      case 'vibe':
        runWithVibe(agentDir, manifest, { prompt: options.prompt, workspace: options.workspace });
        break;
      case 'lyzr':
        await runWithLyzr(agentDir, manifest, { prompt: options.prompt, workspace: options.workspace });
        break;
      case 'github':
        await runWithGitHub(agentDir, manifest, { prompt: options.prompt, workspace: options.workspace });
        break;
      case 'prompt':
        console.log(exportToSystemPrompt(agentDir));
        break;
      default:
        error(`Unknown adapter: ${adapter}`);
        process.exit(1);
    }
  } catch (e) {
    error(`Run failed: ${(e as Error).message}`);
    process.exit(1);
  } finally {
    if (cleanup) cleanup();
  }
}

function detectAdapterFromFile(agentDir: string): string | null {
  const adapterFile = join(agentDir, '.gitagent_adapter');
  if (!existsSync(adapterFile)) return null;
  const val = readFileSync(adapterFile, 'utf-8').trim().toLowerCase();
  if (!val) return null;
  info(`Detected adapter from .gitagent_adapter: ${val}`);
  return val;
}

/** Model name prefixes -> adapter, in detection priority order (OQ-1). */
const MODEL_PREFIX_ADAPTERS: ReadonlyArray<{ prefixes: readonly string[]; adapter: string }> = [
  { prefixes: ['claude'], adapter: 'claude' },
  { prefixes: ['gpt', 'o1', 'o3'], adapter: 'openai' },
  { prefixes: ['mistral', 'codestral'], adapter: 'vibe' },
];

/** Filesystem markers -> adapter, in detection priority order (OQ-1). */
const ADAPTER_FILE_HINTS: ReadonlyArray<{ files: readonly string[]; adapter: string; label: string }> = [
  { files: ['.vibe'], adapter: 'vibe', label: '.vibe directory' },
  { files: ['CLAUDE.md', '.claude'], adapter: 'claude', label: 'CLAUDE.md/.claude' },
  { files: ['.cursorrules'], adapter: 'openai', label: '.cursorrules' },
  { files: ['crew.yaml', 'crewai.yaml'], adapter: 'crewai', label: 'crew.yaml' },
  { files: ['.lyzr_agent_id'], adapter: 'lyzr', label: '.lyzr_agent_id' },
  { files: ['.github_models'], adapter: 'github', label: '.github_models' },
  { files: ['opencode.json'], adapter: 'opencode', label: 'opencode.json' },
];

function detectAdapterFromModel(manifest: AgentManifest): string | null {
  const model = manifest.model?.preferred;
  if (!model) return null;
  for (const entry of MODEL_PREFIX_ADAPTERS) {
    if (entry.prefixes.some(prefix => model.startsWith(prefix))) {
      info(`Auto-detected adapter: ${entry.adapter} (from model preference)`);
      return entry.adapter;
    }
  }
  return null;
}

/**
 * Auto-detect the best adapter from the agent definition.
 *
 * Priority (OQ-1):
 * 1. .gitagent_adapter file in the repo (explicit preference)
 * 2. Model name hints (claude->claude, gpt/o1/o3->openai, mistral/codestral->vibe)
 * 3. Vibe workspace marker (.vibe directory)
 * 4. Presence of framework-specific files (CLAUDE.md, .cursorrules, etc.)
 * 5. Default: claude
 */
export function detectAdapter(agentDir: string, manifest: AgentManifest): string {
  return detectAdapterFromFile(agentDir)
    ?? detectAdapterFromModel(manifest)
    ?? detectAdapterFromFileHints(agentDir)
    ?? defaultAdapter();
}

/** Step 3./4. above: first matching filesystem marker wins. */
function detectAdapterFromFileHints(agentDir: string): string | null {
  for (const hint of ADAPTER_FILE_HINTS) {
    if (hint.files.some(file => existsSync(join(agentDir, file)))) {
      info(`Auto-detected adapter: ${hint.adapter} (from ${hint.label})`);
      return hint.adapter;
    }
  }
  return null;
}

/** Step 5. above: the fallback adapter. */
function defaultAdapter(): string {
  info('Using default adapter: claude');
  return 'claude';
}
