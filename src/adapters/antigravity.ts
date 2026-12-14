import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import yaml from 'js-yaml';
import {
  agentDirExists,
  loadAgentManifest,
  loadFileIfExists,
  loadYamlIfExists,
  type AgentManifest,
} from '../utils/loader.js';
import { buildComplianceSection, buildMcpServersConfig, resolveEffectiveModel, type ExportModelOverrides } from './shared.js';

export type AntigravityInstallScope = 'workspace' | 'global';
export type AntigravityExportMode = 'standalone' | 'plugin';

export interface AntigravityExportOptions {
  /** Explicit output directory (`-o <dir>`). Overrides `--install` and default. */
  outputDir?: string;
  /** Optional install scope (`workspace` or `global`). */
  install?: AntigravityInstallScope;
  /** Working directory for resolving relative paths and `workspace` install (defaults to `process.cwd()`). */
  cwd?: string;
  /** Home directory override for `global` install (defaults to `os.homedir()`). */
  homeDir?: string;
  /** Optional export-time model overrides for lead and sub-agents. */
  modelOverrides?: ExportModelOverrides;
}

export interface AntigravityExportResult {
  mode: AntigravityExportMode;
  agentName: string;
  outputDir: string;
  /** Relative paths (from `outputDir`) of all written files/directories. */
  files: string[];
}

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
  transport?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  input_schema?: Record<string, unknown>;
}

/** Tool definition emitted into an agent markdown's `## Tools` section. */
interface ToolDoc {
  name: string;
  description?: string;
  input_schema?: Record<string, unknown>;
}

/**
 * Load the tool definitions from `tools/*.yaml`, keyed by both the yaml `name`
 * and the file base name so manifests referencing either form resolve.
 */
function loadToolDocs(agentDir: string): Map<string, ToolDoc> {
  const docs = new Map<string, ToolDoc>();
  const toolsDir = join(agentDir, 'tools');
  if (!existsSync(toolsDir)) return docs;

  for (const entry of readdirSync(toolsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) continue;
    const tool = loadYamlIfExists<ToolYaml>(join(toolsDir, entry.name));
    if (!tool || typeof tool.name !== 'string' || !tool.name) continue;

    const doc: ToolDoc = { name: tool.name };
    if (tool.description) doc.description = tool.description;
    if (tool.input_schema) doc.input_schema = tool.input_schema;

    docs.set(tool.name, doc);
    const base = entry.name.replace(/\.ya?ml$/i, '');
    if (base !== tool.name) docs.set(base, doc);
  }
  return docs;
}

/** Resolve the tool docs a manifest declares; undeclared or missing docs are skipped. */
function resolveDeclaredToolDocs(declared: string[] | undefined, docs: Map<string, ToolDoc>): ToolDoc[] {
  return (declared ?? [])
    .map(name => docs.get(name))
    .filter((doc): doc is ToolDoc => doc !== undefined);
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

function sanitizeAgentName(name: string): string {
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

function resolveTargetDir(
  agentName: string,
  isMultiAgent: boolean,
  options: AntigravityExportOptions,
): string {
  const cwd = options.cwd ? resolve(options.cwd) : process.cwd();
  const home = options.homeDir ? resolve(options.homeDir) : homedir();

  if (options.outputDir) {
    return resolve(cwd, options.outputDir);
  }

  if (options.install === 'workspace') {
    return isMultiAgent
      ? join(cwd, '.agents', 'plugins', agentName)
      : join(cwd, '.agents');
  }

  if (options.install === 'global') {
    return isMultiAgent
      ? join(home, '.gemini', 'config', 'plugins', agentName)
      : join(home, '.gemini', 'config');
  }

  return join(cwd, `${agentName}-antigravity`);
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
      name: sanitizeAgentName(manifest.name || entry.name),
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

function collectFilesRecursive(dir: string, prefix: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full, rel));
    } else {
      results.push(rel);
    }
  }
  return results;
}

function buildToolsSection(tools: ToolDoc[]): string {
  const lines: string[] = ['## Tools', ''];
  for (const tool of tools) {
    lines.push(`### ${tool.name}`, '');
    if (tool.description) lines.push(tool.description);
    if (tool.input_schema) {
      lines.push('', '```yaml', yaml.dump(tool.input_schema).trimEnd(), '```');
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

function buildAgentMarkdown(params: {
  name: string;
  description: string;
  mainAgent: boolean;
  subagent: boolean;
  model?: string;
  reasoningEffort?: string;
  skills: string[];
  rules: string[];
  subAgents?: string[];
  soul: string | null;
  prompt: string | null;
  extraRules?: string | null;
  tools?: ToolDoc[];
}): string {
  const frontmatter: Record<string, unknown> = {
    name: params.name,
    description: params.description,
    mainAgent: params.mainAgent,
    subagent: params.subagent,
  };

  if (params.model) {
    // Discovery can return a display name. The CLI drops the entire agent
    // when its frontmatter contains anything except a supported tier.
    frontmatter.model = ['inherit', 'flash_lite', 'flash', 'pro'].includes(params.model)
      ? params.model
      : 'inherit';
  }
  if (params.reasoningEffort) {
    frontmatter.reasoning_effort = params.reasoningEffort;
  }

  if (params.skills.length > 0) {
    frontmatter.skills = params.skills.map((s) => `../skills/${s}`);
  }

  if (params.rules.length > 0) {
    frontmatter.rules = params.rules.map((r) => `../rules/${r}`);
  }

  if (params.subAgents && params.subAgents.length > 0) {
    frontmatter.agents = params.subAgents;
  }

  const fmYaml = yaml.dump(frontmatter, { lineWidth: 120, noRefs: true }).trimEnd();
  const bodyParts: string[] = [];

  if (params.soul?.trim()) {
    bodyParts.push(params.soul.trim());
  }
  if (params.prompt?.trim()) {
    bodyParts.push(params.prompt.trim());
  }
  if (params.extraRules?.trim()) {
    bodyParts.push(`## Agent Rules\n\n${params.extraRules.trim()}`);
  }
  if (params.tools && params.tools.length > 0) {
    bodyParts.push(buildToolsSection(params.tools));
  }
  if (bodyParts.length === 0) {
    bodyParts.push(params.description);
  }

  return `---\n${fmYaml}\n---\n\n# System Prompt\n\n${bodyParts.join('\n\n')}\n`;
}

function buildCommandMarkdown(workflowName: string, wf: WorkflowYaml): string {
  const name = sanitizeAgentName(wf.name || workflowName);
  const description = wf.description || `Workflow: ${name}`;
  const fm: Record<string, unknown> = {
    name,
    description,
  };
  if (wf.triggers && wf.triggers.length > 0) {
    fm.triggers = wf.triggers;
  }

  const fmYaml = yaml.dump(fm, { lineWidth: 120, noRefs: true }).trimEnd();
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

function buildMcpConfigFromRepo(
  agentDir: string,
  manifest: AgentManifest,
): Record<string, unknown> | null {
  const merged: Record<string, unknown> = {};

  const fromManifest = buildMcpServersConfig(manifest.mcp_servers);
  if (fromManifest) {
    Object.assign(merged, fromManifest);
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
        serverEntry.command = tool.command;
        if (tool.args) serverEntry.args = tool.args;
      }
      if (tool.url) {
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

function mapHookEventName(event?: string): string {
  switch (event) {
    case 'pre_tool_use':
    case 'PreToolUse':
      return 'PreToolUse';
    case 'post_tool_use':
    case 'PostToolUse':
      return 'PostToolUse';
    case 'pre_invocation':
    case 'PreInvocation':
      return 'PreInvocation';
    case 'post_invocation':
    case 'PostInvocation':
      return 'PostInvocation';
    case 'session_start':
    case 'SessionStart':
      return 'SessionStart';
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
  if (!raw) return null;

  const hooksList = Array.isArray(raw.hooks) ? raw.hooks : [];
  if (hooksList.length === 0) return null;

  const result: Record<string, Record<string, unknown>> = {};
  hooksList.forEach((h, idx) => {
    const hookName = h.name || `hook-${idx + 1}`;
    const eventName = mapHookEventName(h.event);
    const cmd = h.command || h.script;
    if (!cmd) return;

    const handler: Record<string, unknown> = {
      type: 'command',
      command: cmd,
    };
    if (h.timeout !== undefined) handler.timeout = h.timeout;

    const matcherEntry: Record<string, unknown> = {
      matcher: h.matcher || '.*',
      hooks: [handler],
    };

    const hookObj: Record<string, unknown> = {
      [eventName]: [matcherEntry],
    };
    if (h.enabled === false) {
      hookObj.enabled = false;
    }

    result[hookName] = hookObj;
  });

  return Object.keys(result).length > 0 ? result : null;
}

function writeRelFile(outputDir: string, relPath: string, content: string, written: string[]): void {
  const fullPath = join(outputDir, relPath);
  mkdirSync(join(fullPath, '..'), { recursive: true });
  writeFileSync(fullPath, content, 'utf-8');
  written.push(relPath);
}

function copySkills(agentDir: string, outputDir: string, written: string[]): string[] {
  const availableSkills = listSkillNames(agentDir);
  for (const skillName of availableSkills) {
    const srcSkillDir = join(agentDir, 'skills', skillName);
    const dstSkillDir = join(outputDir, 'skills', skillName);
    cpSync(srcSkillDir, dstSkillDir, { recursive: true });
    written.push(...collectFilesRecursive(dstSkillDir, `skills/${skillName}`));
  }
  return availableSkills;
}

function emitRules(
  agentDir: string,
  outputDir: string,
  agentName: string,
  manifest: AgentManifest,
  isMultiAgent: boolean,
  written: string[],
): string[] {
  const emittedRuleFiles: string[] = [];
  const rootRules = loadFileIfExists(join(agentDir, 'RULES.md'));
  const complianceSection = manifest.compliance
    ? buildComplianceSection(manifest.compliance)
    : '';

  if (rootRules || complianceSection) {
    const ruleFileName = `${agentName}.md`;
    const parts = [rootRules?.trim(), complianceSection.trim()].filter(Boolean);
    writeRelFile(
      outputDir,
      `rules/${ruleFileName}`,
      `---\ndescription: Rules and compliance constraints for ${agentName}\n---\n\n${parts.join('\n\n')}\n`,
      written,
    );
    emittedRuleFiles.push(ruleFileName);
  }

  if (isMultiAgent) {
    const duties = loadFileIfExists(join(agentDir, 'DUTIES.md'));
    if (duties?.trim()) {
      const dutiesFileName = 'duties.md';
      writeRelFile(
        outputDir,
        `rules/${dutiesFileName}`,
        `---\ndescription: Segregation of duties matrix for ${agentName}\n---\n\n${duties.trim()}\n`,
        written,
      );
      emittedRuleFiles.push(dutiesFileName);
    }
  }

  return emittedRuleFiles;
}

function emitWorkflowCommands(agentDir: string, outputDir: string, written: string[]): void {
  const workflowsDir = join(agentDir, 'workflows');
  if (!existsSync(workflowsDir)) return;

  const wfEntries = readdirSync(workflowsDir, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.ya?ml$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of wfEntries) {
    const wf = loadYamlIfExists<WorkflowYaml>(join(workflowsDir, entry.name));
    if (!wf) continue;
    const baseName = sanitizeAgentName(wf.name || entry.name.replace(/\.ya?ml$/i, ''));
    writeRelFile(outputDir, `commands/${baseName}.md`, buildCommandMarkdown(baseName, wf), written);
  }
}

function emitAgents(params: {
  agentDir: string;
  outputDir: string;
  agentName: string;
  manifest: AgentManifest;
  subAgents: SubAgentEntry[];
  availableSkills: string[];
  emittedRuleFiles: string[];
  written: string[];
  modelOverrides?: ExportModelOverrides;
}): void {
  const { agentDir, outputDir, agentName, manifest, subAgents, availableSkills, emittedRuleFiles, written, modelOverrides } = params;
  const isMultiAgent = subAgents.length > 0;
  const rootSkillSet = new Set((manifest.skills ?? []).filter((s) => availableSkills.includes(s)));
  const rootSkills = rootSkillSet.size > 0 ? Array.from(rootSkillSet) : availableSkills;
  const leadSel = resolveEffectiveModel(manifest, modelOverrides);
  const leadModel = leadSel?.model;
  const toolDocs = loadToolDocs(agentDir);

  const rootAgentMd = buildAgentMarkdown({
    name: agentName,
    description: manifest.description,
    mainAgent: true,
    subagent: false,
    model: leadModel,
    reasoningEffort: leadSel?.reasoningLevel,
    skills: rootSkills,
    rules: emittedRuleFiles,
    subAgents: isMultiAgent ? subAgents.map((s) => s.name) : undefined,
    soul: loadFileIfExists(join(agentDir, 'SOUL.md')),
    prompt: loadFileIfExists(join(agentDir, 'PROMPT.md')),
    tools: resolveDeclaredToolDocs(manifest.tools, toolDocs),
  });
  writeRelFile(outputDir, `agents/${agentName}.md`, rootAgentMd, written);

  for (const sub of subAgents) {
    const subSkills = (sub.manifest.skills ?? []).filter((s) => availableSkills.includes(s));
    const subSel = resolveEffectiveModel(sub.manifest, modelOverrides, sub.name);
    const subModel = subSel?.model ?? leadModel;
    const subMd = buildAgentMarkdown({
      name: sub.name,
      description: sub.manifest.description,
      mainAgent: false,
      subagent: true,
      model: subModel,
      reasoningEffort: subSel?.reasoningLevel ?? leadSel?.reasoningLevel,
      skills: subSkills,
      rules: emittedRuleFiles,
      soul: loadFileIfExists(join(sub.dir, 'SOUL.md')),
      prompt: loadFileIfExists(join(sub.dir, 'PROMPT.md')),
      extraRules: loadFileIfExists(join(sub.dir, 'RULES.md')),
      tools: resolveDeclaredToolDocs(sub.manifest.tools, toolDocs),
    });
    writeRelFile(outputDir, `agents/${sub.name}.md`, subMd, written);
  }
}

function emitPluginFiles(params: {
  agentDir: string;
  outputDir: string;
  agentName: string;
  manifest: AgentManifest;
  subAgents: SubAgentEntry[];
  availableSkills: string[];
  written: string[];
}): void {
  const { agentDir, outputDir, agentName, manifest, subAgents, availableSkills, written } = params;
  const pluginJson: Record<string, unknown> = {
    $schema: 'https://antigravity.google/schemas/v1/plugin.json',
    name: agentName,
    displayName: toDisplayName(agentName),
    version: manifest.version || '0.1.0',
    description: manifest.description,
  };
  if (manifest.author) pluginJson.author = manifest.author;
  if (availableSkills.length > 0) pluginJson.skills = availableSkills.map((s) => `skills/${s}`);
  pluginJson.agents = [agentName, ...subAgents.map((s) => s.name)].map((a) => `agents/${a}.md`);

  writeRelFile(outputDir, 'plugin.json', JSON.stringify(pluginJson, null, 2) + '\n', written);

  const mcpConfig = buildMcpConfigFromRepo(agentDir, manifest);
  if (mcpConfig) {
    writeRelFile(outputDir, 'mcp_config.json', JSON.stringify(mcpConfig, null, 2) + '\n', written);
  }

  const hooksJson = buildHooksJsonFromRepo(agentDir);
  if (hooksJson) {
    writeRelFile(outputDir, 'hooks.json', JSON.stringify(hooksJson, null, 2) + '\n', written);
  }
}

/**
 * Export an OpenGAP agent repository to Antigravity CLI format.
 *
 * - Single-agent repos (no `agents/` subdirectories) emit standalone
 *   `agents/`, `skills/`, `commands/`, and `rules/` artifacts.
 * - Multi-agent repos (`agents/` present) emit a complete Antigravity CLI
 *   plugin (`plugin.json`, `agents/`, `skills/`, `rules/`, `commands/`,
 *   `mcp_config.json`, and optional `hooks.json`).
 */
export function exportToAntigravity(
  dir: string,
  options: AntigravityExportOptions = {},
): AntigravityExportResult {
  const agentDir = resolve(dir);
  const manifest = loadAgentManifest(agentDir);
  const agentName = sanitizeAgentName(manifest.name);
  const subAgents = discoverSubAgents(agentDir);
  const isMultiAgent = subAgents.length > 0;
  const mode: AntigravityExportMode = isMultiAgent ? 'plugin' : 'standalone';
  const outputDir = resolveTargetDir(agentName, isMultiAgent, options);

  mkdirSync(outputDir, { recursive: true });
  const written: string[] = [];

  const availableSkills = copySkills(agentDir, outputDir, written);
  const emittedRuleFiles = emitRules(agentDir, outputDir, agentName, manifest, isMultiAgent, written);
  emitWorkflowCommands(agentDir, outputDir, written);
  emitAgents({ agentDir, outputDir, agentName, manifest, subAgents, availableSkills, emittedRuleFiles, written, modelOverrides: options.modelOverrides });

  if (isMultiAgent) {
    emitPluginFiles({ agentDir, outputDir, agentName, manifest, subAgents, availableSkills, written });
  }

  return {
    mode,
    agentName,
    outputDir,
    files: written.sort(),
  };
}
