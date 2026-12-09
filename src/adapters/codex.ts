import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import yaml from 'js-yaml';
import {
  agentDirExists,
  loadAgentManifest,
  loadFileIfExists,
  loadYamlIfExists,
  type AgentManifest,
} from '../utils/loader.js';
import { loadAllSkills, getAllowedTools } from '../utils/skill-loader.js';
import { buildComplianceSection, buildMcpServersConfig, resolveEffectiveModel, type ExportModelOverrides } from './shared.js';

export type CodexInstallScope = 'workspace' | 'global';
export type CodexExportMode = 'standalone' | 'plugin';

export interface CodexExportOptions {
  /** Explicit output directory (`-o <dir>`). Overrides `--install` and default. */
  outputDir?: string;
  /** Optional install scope (`workspace` or `global`). */
  install?: CodexInstallScope;
  /** Working directory for resolving relative paths and `workspace` install (defaults to `process.cwd()`). */
  cwd?: string;
  /** Home directory override for `global` install (defaults to `os.homedir()`). */
  homeDir?: string;
  /** Optional export-time model overrides for lead and sub-agents. */
  modelOverrides?: ExportModelOverrides;
}

export interface CodexExportResult {
  mode: CodexExportMode;
  agentName: string;
  outputDir: string;
  /** Paths (relative to `outputDir`) of all written files. */
  files: string[];
}

/**
 * Export a gitagent to OpenAI Codex CLI format.
 *
 * Codex CLI (openai/codex) uses:
 *   - AGENTS.md              (custom agent instructions, project root)
 *   - codex.json             (model and provider configuration)
 *
 * Reference: https://github.com/openai/codex
 */
export interface CodexExport {
  /** Content for AGENTS.md */
  instructions: string;
  /** Content for codex.json */
  config: Record<string, unknown>;
}

/**
 * Export a gitagent directory to Codex CLI format.
 */
export function exportToCodex(dir: string, modelOverrides?: ExportModelOverrides): CodexExport {
  const agentDir = resolve(dir);
  const manifest = loadAgentManifest(agentDir);

  const instructions = buildInstructions(agentDir, manifest);
  const config = buildConfig(manifest, modelOverrides);

  return { instructions, config };
}

/**
 * Export as a single string (for `gitagent export -f codex`).
 */
export function exportToCodexString(dir: string, modelOverrides?: ExportModelOverrides): string {
  const exp = exportToCodex(dir, modelOverrides);
  const parts: string[] = [];

  parts.push('# === AGENTS.md ===');
  parts.push(exp.instructions);
  parts.push('\n# === codex.json ===');
  parts.push(JSON.stringify(exp.config, null, 2));

  return parts.join('\n');
}

function buildInstructions(
  agentDir: string,
  manifest: ReturnType<typeof loadAgentManifest>,
): string {
  const parts: string[] = [];

  // Agent identity
  parts.push(`# ${manifest.name}`);
  parts.push(`${manifest.description}`);
  parts.push('');

  // SOUL.md — persona / identity
  const soul = loadFileIfExists(join(agentDir, 'SOUL.md'));
  if (soul) {
    parts.push(soul);
    parts.push('');
  }

  // RULES.md — constraints and operational rules
  const rules = loadFileIfExists(join(agentDir, 'RULES.md'));
  if (rules) {
    parts.push(rules);
    parts.push('');
  }

  // DUTIES.md — segregation of duties policy
  const duty = loadFileIfExists(join(agentDir, 'DUTIES.md'));
  if (duty) {
    parts.push(duty);
    parts.push('');
  }

  // Skills — include full instructions (Codex reads AGENTS.md as a single file)
  const skillsDir = join(agentDir, 'skills');
  const skills = loadAllSkills(skillsDir);
  if (skills.length > 0) {
    parts.push('## Skills');
    parts.push('');
    for (const skill of skills) {
      const toolsList = getAllowedTools(skill.frontmatter);
      const toolsNote = toolsList.length > 0 ? `\nAllowed tools: ${toolsList.join(', ')}` : '';
      parts.push(`### ${skill.frontmatter.name}`);
      parts.push(`${skill.frontmatter.description}${toolsNote}`);
      parts.push('');
      parts.push(skill.instructions);
      parts.push('');
    }
  }

  // Tools
  const toolsDir = join(agentDir, 'tools');
  if (existsSync(toolsDir)) {
    const toolFiles = readdirSync(toolsDir).filter(f => f.endsWith('.yaml'));
    if (toolFiles.length > 0) {
      parts.push('## Tools');
      parts.push('');
      for (const file of toolFiles) {
        try {
          const content = readFileSync(join(toolsDir, file), 'utf-8');
          const toolConfig = yaml.load(content) as {
            name?: string;
            description?: string;
            input_schema?: Record<string, unknown>;
          };
          if (toolConfig?.name) {
            parts.push(`### ${toolConfig.name}`);
            if (toolConfig.description) {
              parts.push(toolConfig.description);
            }
            if (toolConfig.input_schema) {
              parts.push('');
              parts.push('```yaml');
              parts.push(yaml.dump(toolConfig.input_schema).trimEnd());
              parts.push('```');
            }
            parts.push('');
          }
        } catch { /* skip malformed tools */ }
      }
    }
  }

  // Knowledge (always_load documents)
  const knowledgeDir = join(agentDir, 'knowledge');
  const indexPath = join(knowledgeDir, 'index.yaml');
  if (existsSync(indexPath)) {
    const index = yaml.load(readFileSync(indexPath, 'utf-8')) as {
      documents?: Array<{ path: string; always_load?: boolean }>;
    };

    if (index.documents) {
      const alwaysLoad = index.documents.filter(d => d.always_load);
      if (alwaysLoad.length > 0) {
        parts.push('## Knowledge');
        parts.push('');
        for (const doc of alwaysLoad) {
          const content = loadFileIfExists(join(knowledgeDir, doc.path));
          if (content) {
            parts.push(`### ${doc.path}`);
            parts.push(content);
            parts.push('');
          }
        }
      }
    }
  }

  // Compliance constraints
  if (manifest.compliance) {
    const constraints = buildComplianceSection(manifest.compliance);
    if (constraints) {
      parts.push(constraints);
      parts.push('');
    }
  }

  return parts.join('\n').trimEnd() + '\n';
}

function buildConfig(manifest: ReturnType<typeof loadAgentManifest>, modelOverrides?: ExportModelOverrides): Record<string, unknown> {
  const config: Record<string, unknown> = {};

  // Map model preference to Codex CLI model format
  // Codex CLI config.json accepts: { model: "string", provider?: "openai|azure|..." }
  const effectiveModel = resolveEffectiveModel(manifest, modelOverrides);
  if (effectiveModel?.model) {
    const model = effectiveModel.model;
    config.model = model;

    // Add provider hint when it can be inferred from the model name
    const provider = effectiveModel.providerId ?? inferProvider(model);
    if (provider !== 'openai') {
      // Only emit provider when non-default — Codex defaults to openai
      config.provider = provider;
    }
    if (effectiveModel.reasoningLevel) {
      config.reasoning_effort = effectiveModel.reasoningLevel;
    }
  }

  // MCP servers
  const mcpServers = buildMcpServersConfig(manifest.mcp_servers);
  if (mcpServers) {
    config.mcpServers = mcpServers;
  }

  return config;
}

/**
 * Infer the Codex CLI provider name from a model identifier.
 * Codex CLI providers: openai (default), azure, ollama, openai-compatible
 */
function inferProvider(model: string): string {
  if (model.startsWith('claude') || model.includes('anthropic')) return 'openai-compatible';
  if (model.startsWith('gemini') || model.includes('google')) return 'openai-compatible';
  if (model.startsWith('deepseek')) return 'openai-compatible';
  if (model.startsWith('llama') || model.startsWith('mistral') || model.startsWith('qwen')) return 'ollama';
  if (model.startsWith('o1') || model.startsWith('o3') || model.startsWith('o4') || model.startsWith('gpt')) return 'openai';
  if (model.startsWith('codex')) return 'openai';
  return 'openai';
}

// ---------------------------------------------------------------------------
// Directory-based Codex Exporter (standalone & plugin)
// ---------------------------------------------------------------------------

interface SubAgentEntry {
  name: string;
  dir: string;
  manifest: AgentManifest;
}

interface WorkflowStepYaml {
  agent?: string;
  prompt?: string;
  depends_on?: string[];
  conditions?: string[];
  inputs?: Record<string, unknown>;
  outputs?: string[];
}

interface WorkflowYaml {
  name?: string;
  description?: string;
  triggers?: string[];
  steps?: Record<string, WorkflowStepYaml> | Array<WorkflowStepYaml & { name?: string }>;
}

interface ToolYaml {
  name?: string;
  description?: string;
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

interface HooksYaml {
  hooks?: Array<{
    event?: string;
    matcher?: string;
    command?: string;
    script?: string;
    timeout?: number;
    enabled?: boolean;
    name?: string;
  }>;
  [key: string]: unknown;
}

function sanitizeCodexName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned) return 'agent';
  return /^[a-z]/.test(cleaned) ? cleaned : `a-${cleaned}`;
}

function toDisplayName(name: string): string {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function discoverSubAgents(agentDir: string): SubAgentEntry[] {
  const agentsDir = join(agentDir, 'agents');
  if (!existsSync(agentsDir)) return [];

  const entries = readdirSync(agentsDir, { withFileTypes: true });
  const subAgents: SubAgentEntry[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const subDir = join(agentsDir, entry.name);
    if (!agentDirExists(subDir)) continue;
    const manifest = loadAgentManifest(subDir);
    subAgents.push({
      name: sanitizeCodexName(manifest.name || entry.name),
      dir: subDir,
      manifest,
    });
  }

  return subAgents.sort((a, b) => a.name.localeCompare(b.name));
}

function listSkillNames(agentDir: string): string[] {
  const skillsDir = join(agentDir, 'skills');
  if (!existsSync(skillsDir)) return [];

  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(skillsDir, entry.name, 'SKILL.md')))
    .map((entry) => entry.name)
    .sort();
}

function collectFilesRecursive(dir: string, relBase: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const rel = join(relBase, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full, rel));
    } else {
      results.push(rel);
    }
  }
  return results;
}

function writeTargetFile(
  rootForRel: string,
  targetPath: string,
  content: string,
  written: string[],
): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, content, 'utf-8');
  written.push(relative(rootForRel, targetPath));
}

function escapeTomlMultiline(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/"""/g, '""\\"');
}

function serializeAgentToml(params: {
  name: string;
  description: string;
  model?: string;
  reasoningEffort?: string;
  developerInstructions: string;
}): string {
  const lines: string[] = [
    `name = ${JSON.stringify(params.name)}`,
    `description = ${JSON.stringify(params.description)}`,
  ];
  if (params.model) {
    lines.push(`model = ${JSON.stringify(params.model)}`);
  }
  if (params.reasoningEffort) {
    lines.push(`model_reasoning_effort = ${JSON.stringify(params.reasoningEffort)}`);
  }
  lines.push(
    `developer_instructions = """\n${escapeTomlMultiline(params.developerInstructions.trim())}\n"""`,
  );
  return lines.join('\n') + '\n';
}

function buildDeveloperInstructions(
  dir: string,
  manifest: AgentManifest,
  extraRules?: string | null,
): string {
  const parts: string[] = [];
  const soul = loadFileIfExists(join(dir, 'SOUL.md'));
  if (soul?.trim()) parts.push(soul.trim());

  const prompt = loadFileIfExists(join(dir, 'PROMPT.md'));
  if (prompt?.trim()) parts.push(prompt.trim());

  const rules = loadFileIfExists(join(dir, 'RULES.md'));
  if (rules?.trim()) parts.push(rules.trim());

  const duties = loadFileIfExists(join(dir, 'DUTIES.md'));
  if (duties?.trim()) parts.push(duties.trim());

  if (extraRules?.trim()) parts.push(extraRules.trim());

  if (manifest.compliance) {
    const compliance = buildComplianceSection(manifest.compliance);
    if (compliance.trim()) parts.push(compliance.trim());
  }

  if (parts.length === 0) {
    parts.push(manifest.description);
  }

  return parts.join('\n\n');
}

function buildWorkflowSkillMarkdown(workflowName: string, wf: WorkflowYaml): string {
  const name = sanitizeCodexName(wf.name || workflowName);
  const description = wf.description || `Workflow: ${name}`;
  const fmYaml = yaml.dump({ name, description }, { lineWidth: 120, noRefs: true }).trimEnd();

  const lines: string[] = [`# ${toDisplayName(name)}`, '', description, ''];

  if (wf.triggers && wf.triggers.length > 0) {
    lines.push('## Triggers', '');
    for (const t of wf.triggers) {
      lines.push(`- \`${t}\``);
    }
    lines.push('');
  }

  if (wf.steps) {
    lines.push('## Steps', '');
    const stepEntries: Array<[string, WorkflowStepYaml]> = Array.isArray(wf.steps)
      ? wf.steps.map((s, idx) => [s.name || `step-${idx + 1}`, s])
      : Object.entries(wf.steps);

    for (const [stepId, step] of stepEntries) {
      lines.push(`### ${stepId}`);
      if (step.agent) {
        lines.push(`- **Agent:** \`${step.agent}\``);
      }
      if (step.depends_on && step.depends_on.length > 0) {
        lines.push(`- **Depends on:** ${step.depends_on.map((d) => `\`${d}\``).join(', ')}`);
      }
      if (step.conditions && step.conditions.length > 0) {
        lines.push(`- **Conditions:** ${step.conditions.map((c) => `\`${c}\``).join(', ')}`);
      }
      if (step.outputs && step.outputs.length > 0) {
        lines.push(`- **Outputs:** ${step.outputs.map((o) => `\`${o}\``).join(', ')}`);
      }
      if (step.prompt) {
        lines.push('', step.prompt.trim());
      }
      lines.push('');
    }
  }

  return `---\n${fmYaml}\n---\n\n${lines.join('\n').trimEnd()}\n`;
}

function copyAndConvertSkills(
  agentDir: string,
  skillsTargetDir: string,
  rootForRel: string,
  written: string[],
): string[] {
  const skillNames = listSkillNames(agentDir);
  const emitted = new Set<string>();

  for (const skillName of skillNames) {
    const srcSkillDir = join(agentDir, 'skills', skillName);
    const dstSkillDir = join(skillsTargetDir, skillName);
    cpSync(srcSkillDir, dstSkillDir, { recursive: true });
    written.push(...collectFilesRecursive(dstSkillDir, relative(rootForRel, dstSkillDir)));
    emitted.add(skillName);
  }

  const workflowsDir = join(agentDir, 'workflows');
  if (existsSync(workflowsDir)) {
    const wfEntries = readdirSync(workflowsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.ya?ml$/i.test(e.name))
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of wfEntries) {
      const wf = loadYamlIfExists<WorkflowYaml>(join(workflowsDir, entry.name));
      if (!wf) continue;
      const wfName = sanitizeCodexName(wf.name || entry.name.replace(/\.ya?ml$/i, ''));
      if (emitted.has(wfName)) continue;

      const dstSkillMd = join(skillsTargetDir, wfName, 'SKILL.md');
      writeTargetFile(rootForRel, dstSkillMd, buildWorkflowSkillMarkdown(wfName, wf), written);
      emitted.add(wfName);
    }
  }

  return Array.from(emitted).sort();
}

function buildMcpJsonFromRepo(
  agentDir: string,
  manifest: AgentManifest,
): Record<string, unknown> | null {
  const merged: Record<string, Record<string, unknown>> = {};

  const fromManifest = buildMcpServersConfig(manifest.mcp_servers);
  if (fromManifest) {
    for (const [name, rawEntry] of Object.entries(fromManifest)) {
      const entry = { ...(rawEntry as Record<string, unknown>) };
      if (!entry.type) {
        entry.type = entry.command ? 'stdio' : entry.url ? 'streamable-http' : 'stdio';
      }
      merged[name] = entry;
    }
  }

  const toolsDir = join(agentDir, 'tools');
  if (existsSync(toolsDir)) {
    for (const entry of readdirSync(toolsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) continue;
      const tool = loadYamlIfExists<ToolYaml>(join(toolsDir, entry.name));
      if (!tool || tool.type !== 'mcp') continue;

      const serverName = tool.name || entry.name.replace(/\.ya?ml$/i, '');
      const serverEntry: Record<string, unknown> = {};
      if (tool.command) {
        serverEntry.type = 'stdio';
        serverEntry.command = tool.command;
        if (tool.args) serverEntry.args = tool.args;
      } else if (tool.url) {
        serverEntry.type = 'streamable-http';
        serverEntry.url = tool.url;
        if (tool.headers) serverEntry.headers = tool.headers;
      }
      if (tool.env) serverEntry.env = tool.env;
      merged[serverName] = serverEntry;
    }
  }

  if (Object.keys(merged).length === 0) return null;
  return { mcpServers: merged };
}

function mapCodexHookEventName(event?: string): string {
  switch (event) {
    case 'pre_tool_use':
    case 'PreToolUse':
      return 'PreToolUse';
    case 'post_tool_use':
    case 'PostToolUse':
      return 'PostToolUse';
    case 'session_start':
    case 'SessionStart':
      return 'SessionStart';
    case 'user_prompt_submit':
    case 'UserPromptSubmit':
      return 'UserPromptSubmit';
    case 'stop':
    case 'Stop':
      return 'Stop';
    default:
      return 'PreToolUse';
  }
}

function buildHooksJsonFromRepo(agentDir: string): Record<string, unknown> | null {
  const hooksYamlPath = join(agentDir, 'hooks', 'hooks.yaml');
  if (!existsSync(hooksYamlPath)) return null;

  const raw = loadYamlIfExists<HooksYaml>(hooksYamlPath);
  if (!raw || !Array.isArray(raw.hooks) || raw.hooks.length === 0) return null;

  const events: Record<string, Array<Record<string, unknown>>> = {};

  for (const h of raw.hooks) {
    if (h.enabled === false) continue;
    const cmd = h.command || h.script;
    if (!cmd) continue;

    const eventName = mapCodexHookEventName(h.event);
    const handler: Record<string, unknown> = {
      type: 'command',
      command: cmd,
    };
    if (h.timeout !== undefined) handler.timeout = h.timeout;

    const matcherGroup: Record<string, unknown> = {
      matcher: h.matcher || '.*',
      hooks: [handler],
    };

    if (!events[eventName]) {
      events[eventName] = [];
    }
    events[eventName].push(matcherGroup);
  }

  if (Object.keys(events).length === 0) return null;
  return { hooks: events };
}

interface MarketplaceEntry {
  name: string;
  source: {
    source: string;
    path: string;
  };
  [key: string]: unknown;
}

interface MarketplaceFile {
  name: string;
  plugins: MarketplaceEntry[];
  [key: string]: unknown;
}

function upsertMarketplaceJson(
  marketplacePath: string,
  pluginName: string,
  pluginRelPath: string,
  rootForRel: string,
  written: string[],
): void {
  let marketplace: MarketplaceFile = {
    name: 'opengap-local',
    plugins: [],
  };

  if (existsSync(marketplacePath)) {
    try {
      const parsed = JSON.parse(readFileSync(marketplacePath, 'utf-8')) as Partial<MarketplaceFile>;
      if (parsed && typeof parsed === 'object') {
        marketplace = {
          ...parsed,
          name: typeof parsed.name === 'string' && parsed.name ? parsed.name : 'opengap-local',
          plugins: Array.isArray(parsed.plugins) ? [...parsed.plugins] : [],
        };
      }
    } catch {
      // Fall back to fresh marketplace if existing file is malformed
    }
  }

  const nextEntry: MarketplaceEntry = {
    name: pluginName,
    source: {
      source: 'local',
      path: pluginRelPath,
    },
  };

  const existingIdx = marketplace.plugins.findIndex((p) => p && p.name === pluginName);
  if (existingIdx >= 0) {
    marketplace.plugins[existingIdx] = {
      ...marketplace.plugins[existingIdx],
      ...nextEntry,
    };
  } else {
    marketplace.plugins.push(nextEntry);
  }

  writeTargetFile(
    rootForRel,
    marketplacePath,
    JSON.stringify(marketplace, null, 2) + '\n',
    written,
  );
}

/**
 * Export an OpenGAP agent repository to OpenAI Codex directory artifacts.
 *
 * - Single-agent repos (no `agents/` subdirectories) export in `standalone` mode:
 *   custom agent TOML (`<name>.toml`), `skills/<name>/SKILL.md` (including converted
 *   `workflows/*.yaml`), and `AGENTS.md`.
 * - Multi-agent repos (`agents/` present) export in `plugin` mode:
 *   `.codex-plugin/plugin.json`, `skills/<name>/SKILL.md`, `.mcp.json`, `hooks.json`,
 *   companion `.codex/agents/<agent>.toml` role files, and `.agents/plugins/marketplace.json`.
 */
export function exportToCodexBundle(
  dir: string,
  options: CodexExportOptions = {},
): CodexExportResult {
  const agentDir = resolve(dir);
  const manifest = loadAgentManifest(agentDir);
  const agentName = sanitizeCodexName(manifest.name);
  const subAgents = discoverSubAgents(agentDir);
  const isMultiAgent = subAgents.length > 0;
  const mode: CodexExportMode = isMultiAgent ? 'plugin' : 'standalone';

  const cwd = options.cwd ? resolve(options.cwd) : process.cwd();
  const home = options.homeDir ? resolve(options.homeDir) : homedir();
  const written: string[] = [];

  if (mode === 'standalone') {
    let outputDir: string;
    let agentsDir: string;
    let skillsDir: string;
    let agentsMdPath: string;

    if (options.outputDir) {
      outputDir = resolve(cwd, options.outputDir);
      agentsDir = outputDir;
      skillsDir = join(outputDir, 'skills');
      agentsMdPath = join(outputDir, 'AGENTS.md');
    } else if (options.install === 'workspace') {
      outputDir = cwd;
      agentsDir = join(cwd, '.codex', 'agents');
      skillsDir = join(cwd, '.agents', 'skills');
      agentsMdPath = join(cwd, 'AGENTS.md');
    } else if (options.install === 'global') {
      outputDir = home;
      agentsDir = join(home, '.codex', 'agents');
      skillsDir = join(home, '.agents', 'skills');
      agentsMdPath = join(home, '.codex', 'AGENTS.md');
    } else {
      outputDir = join(cwd, `${agentName}-codex`);
      agentsDir = outputDir;
      skillsDir = join(outputDir, 'skills');
      agentsMdPath = join(outputDir, 'AGENTS.md');
    }

    mkdirSync(outputDir, { recursive: true });

    const leadSel = resolveEffectiveModel(manifest, options.modelOverrides);
    const agentToml = serializeAgentToml({
      name: agentName,
      description: manifest.description,
      model: leadSel?.model,
      reasoningEffort: leadSel?.reasoningLevel,
      developerInstructions: buildDeveloperInstructions(agentDir, manifest),
    });
    writeTargetFile(outputDir, join(agentsDir, `${agentName}.toml`), agentToml, written);

    copyAndConvertSkills(agentDir, skillsDir, outputDir, written);

    const agentsMd = buildInstructions(agentDir, manifest);
    writeTargetFile(outputDir, agentsMdPath, agentsMd, written);

    return {
      mode,
      agentName,
      outputDir,
      files: written.sort(),
    };
  }

  // Plugin mode
  let outputDir: string;
  let agentsDir: string;
  let marketplacePath: string;
  let pluginRelPath: string;

  if (options.outputDir) {
    outputDir = resolve(cwd, options.outputDir);
    agentsDir = join(outputDir, '.codex', 'agents');
    marketplacePath = join(outputDir, '.agents', 'plugins', 'marketplace.json');
    pluginRelPath = '.';
  } else if (options.install === 'workspace') {
    outputDir = join(cwd, '.codex', 'plugins', agentName);
    agentsDir = join(cwd, '.codex', 'agents');
    marketplacePath = join(cwd, '.agents', 'plugins', 'marketplace.json');
    pluginRelPath = `./.codex/plugins/${agentName}`;
  } else if (options.install === 'global') {
    outputDir = join(home, '.codex', 'plugins', agentName);
    agentsDir = join(home, '.codex', 'agents');
    marketplacePath = join(home, '.agents', 'plugins', 'marketplace.json');
    pluginRelPath = `./.codex/plugins/${agentName}`;
  } else {
    outputDir = join(cwd, `${agentName}-codex`);
    agentsDir = join(outputDir, '.codex', 'agents');
    marketplacePath = join(outputDir, '.agents', 'plugins', 'marketplace.json');
    pluginRelPath = '.';
  }

  mkdirSync(outputDir, { recursive: true });

  const emittedSkills = copyAndConvertSkills(agentDir, join(outputDir, 'skills'), outputDir, written);

  const mcpJson = buildMcpJsonFromRepo(agentDir, manifest);
  if (mcpJson) {
    writeTargetFile(outputDir, join(outputDir, '.mcp.json'), JSON.stringify(mcpJson, null, 2) + '\n', written);
  }

  const hooksJson = buildHooksJsonFromRepo(agentDir);
  if (hooksJson) {
    writeTargetFile(outputDir, join(outputDir, 'hooks.json'), JSON.stringify(hooksJson, null, 2) + '\n', written);
  }

  const pluginJson: Record<string, unknown> = {
    name: agentName,
    version: manifest.version || '0.1.0',
    description: manifest.description,
  };
  if (manifest.author) pluginJson.author = manifest.author;
  if (emittedSkills.length > 0) pluginJson.skills = './skills/';
  if (mcpJson) pluginJson.mcpServers = './.mcp.json';
  if (hooksJson) pluginJson.hooks = './hooks.json';

  writeTargetFile(
    outputDir,
    join(outputDir, '.codex-plugin', 'plugin.json'),
    JSON.stringify(pluginJson, null, 2) + '\n',
    written,
  );

  // Companion .codex/agents/*.toml role files for root agent and every sub-agent
  const leadSel = resolveEffectiveModel(manifest, options.modelOverrides);
  const leadModel = leadSel?.model;
  const rootToml = serializeAgentToml({
    name: agentName,
    description: manifest.description,
    model: leadModel,
    reasoningEffort: leadSel?.reasoningLevel,
    developerInstructions: buildDeveloperInstructions(agentDir, manifest),
  });
  writeTargetFile(outputDir, join(agentsDir, `${agentName}.toml`), rootToml, written);

  for (const sub of subAgents) {
    const subSel = resolveEffectiveModel(sub.manifest, options.modelOverrides, sub.name);
    const subModel = subSel?.model ?? leadModel;
    const subToml = serializeAgentToml({
      name: sub.name,
      description: sub.manifest.description,
      model: subModel,
      reasoningEffort: subSel?.reasoningLevel ?? leadSel?.reasoningLevel,
      developerInstructions: buildDeveloperInstructions(sub.dir, sub.manifest),
    });
    writeTargetFile(outputDir, join(agentsDir, `${sub.name}.toml`), subToml, written);
  }

  upsertMarketplaceJson(marketplacePath, agentName, pluginRelPath, outputDir, written);

  return {
    mode,
    agentName,
    outputDir,
    files: written.sort(),
  };
}
