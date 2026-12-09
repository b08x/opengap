/**
 * Mistral Vibe adapter.
 *
 * Exports a gitagent to a native Mistral Vibe workspace bundle:
 *   - AGENTS.md                    (full instruction context)
 *   - .vibe/config.toml            (default agent, skills, model settings)
 *   - .vibe/mcp.json               (standard mcpServers JSON)
 *   - .vibe/agents/<name>.toml     (subagent definitions, schemaVersion = 1)
 *   - .vibe/skills/<name>/         (copied skill directories)
 *
 * `exportToVibe` returns the bundle in memory; `writeVibeBundle` writes it to
 * a directory with path-safety enforcement (MS-02/MS-03); `exportToVibeString`
 * renders it as one delimited string for the CLI.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import yaml from 'js-yaml';
import { loadAgentManifest, loadFileIfExists, type AgentManifest } from '../utils/loader.js';
import { parseSkillMd } from '../utils/skill-loader.js';
import {
  buildComplianceSection,
  buildMcpServersConfig,
  buildMcpServersMarkdown,
  resolveEffectiveModel,
  type ExportModelOverrides,
} from './shared.js';
import { serializeToml, formatTomlValue } from '../utils/toml.js';
import { warn } from '../utils/format.js';
import {
  collectSkillTreeFiles,
  installPlannedVibeFiles,
  resolveVibeHome,
  type PlannedVibeFile,
  type VibeInstallFilesOptions,
} from './vibe-install.js';

export interface VibeSkillExport {
  /** On-disk skills/ directory name — NEVER derived from frontmatter (MS-03). */
  name: string;
  /** Absolute source directory of the skill (copied verbatim). */
  sourceDir: string;
}

export interface VibeSubagentExport {
  /** File name under .vibe/agents/ (e.g. "researcher.toml"). */
  filename: string;
  /** TOML body (schemaVersion = 1, agentType = "subagent"). */
  toml: string;
}

export interface VibeExport {
  /** Content for AGENTS.md. */
  instructions: string;
  /** Content for .vibe/config.toml. */
  config: string;
  /** mcpServers payload for .vibe/mcp.json (null when no MCP servers). */
  mcp: Record<string, unknown> | null;
  /** Subagent TOML files under .vibe/agents/. */
  subagents: VibeSubagentExport[];
  /** Skill directories to copy into .vibe/skills/. */
  skills: VibeSkillExport[];
}

// ---------------------------------------------------------------------------
// Path safety (MS-02, MS-03, MS-06: shared with the runner and importer)
// ---------------------------------------------------------------------------

/**
 * Reject names that could escape the export target: path separators, "..",
 * leading "-" (argument injection) or leading "." (hidden/parent traversal).
 */
export function assertSafeVibeName(name: string, kind: string): void {
  if (name && !/[\\/]/.test(name) && !name.includes('..') && !name.startsWith('-') && !name.startsWith('.')) {
    return;
  }
  throw new Error(
    `Invalid ${kind} name for Vibe export: "${name}" — ` +
    'names must not contain path separators, "..", a leading "-", or a leading ".".',
  );
}

/** Resolve `relPath` inside `root` and refuse anything that escapes it. */
export function resolveWithin(root: string, relPath: string): string {
  const rootAbs = resolve(root);
  const target = resolve(rootAbs, relPath);
  if (target !== rootAbs && !target.startsWith(rootAbs + sep)) {
    throw new Error(`Refusing to write or copy outside the target directory: ${target}`);
  }
  return target;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

/** Export a gitagent directory to a Mistral Vibe workspace bundle. */
export function exportToVibe(dir: string, modelOverrides?: ExportModelOverrides): VibeExport {
  const agentDir = resolve(dir);
  const manifest = loadAgentManifest(agentDir);
  const skills = collectVibeSkills(agentDir);
  return {
    instructions: buildVibeInstructions(agentDir, manifest),
    config: buildVibeConfig(manifest, skills, modelOverrides),
    mcp: buildMcpServersConfig(manifest.mcp_servers),
    subagents: buildVibeSubagents(agentDir, manifest, modelOverrides),
    skills,
  };
}

/**
 * Export as a single delimited string (for `gitagent export -f vibe`).
 * Every section header is machine-findable with "# === <path> ===".
 */
export function exportToVibeString(dir: string, modelOverrides?: ExportModelOverrides): string {
  const exp = exportToVibe(dir, modelOverrides);
  const parts: string[] = [];
  parts.push('# === AGENTS.md ===');
  parts.push(exp.instructions);
  parts.push('\n# === .vibe/config.toml ===');
  parts.push(exp.config);
  parts.push(mcpJsonSection(exp));
  for (const sub of exp.subagents) {
    parts.push(`\n# === .vibe/agents/${sub.filename} ===`);
    parts.push(sub.toml);
  }
  parts.push('\n# === .vibe/skills ===');
  parts.push(skillsSummarySection(exp));
  return parts.join('\n');
}

function mcpJsonSection(exp: VibeExport): string {
  const payload = exp.mcp !== null ? JSON.stringify({ mcpServers: exp.mcp }, null, 2) : '(omitted — no MCP servers defined)';
  return '\n# === .vibe/mcp.json ===\n' + payload;
}

function skillsSummarySection(exp: VibeExport): string {
  if (exp.skills.length === 0) return '(no skills to copy)';
  const lines = exp.skills.map(s => `- ${s.name}/  (copied from ${s.sourceDir})`);
  return `Skills copied into .vibe/skills/:\n${lines.join('\n')}`;
}

// ---------------------------------------------------------------------------
// Skills collection (MS-03: on-disk dir name is authoritative; MS-10: skip + warn)
// ---------------------------------------------------------------------------

function collectVibeSkills(agentDir: string): VibeSkillExport[] {
  const skillsDir = join(agentDir, 'skills');
  if (!existsSync(skillsDir)) return [];
  const out: VibeSkillExport[] = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    collectVibeSkillEntry(skillsDir, entry.name, out);
  }
  return out;
}

function collectVibeSkillEntry(skillsDir: string, name: string, out: VibeSkillExport[]): void {
  const sourceDir = join(skillsDir, name);
  if (!existsSync(join(sourceDir, 'SKILL.md'))) return;
  if (!vibeSkillParses(sourceDir)) {
    warn(`Skipping unparsable skill directory "skills/${name}": SKILL.md is missing required frontmatter (--- with name, description).`);
    return;
  }
  out.push({ name, sourceDir }); // MS-03: destination derives from the directory name
}

function vibeSkillParses(sourceDir: string): boolean {
  try {
    parseSkillMd(join(sourceDir, 'SKILL.md'));
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Subagent TOML (EX-02; MS-02 validation before synthesis)
// ---------------------------------------------------------------------------

function buildVibeSubagents(
  agentDir: string,
  manifest: AgentManifest,
  modelOverrides?: ExportModelOverrides,
): VibeSubagentExport[] {
  if (!manifest.agents) return [];
  const out: VibeSubagentExport[] = [];
  for (const [name, config] of Object.entries(manifest.agents)) {
    out.push(buildVibeSubagent(agentDir, name, config ?? {}, modelOverrides));
  }
  return out;
}

function buildVibeSubagent(
  agentDir: string,
  name: string,
  config: NonNullable<AgentManifest['agents']>[string],
  modelOverrides?: ExportModelOverrides,
): VibeSubagentExport {
  assertSafeVibeName(name, 'subagent'); // MS-02: reject before anything is written
  const description = config?.description ?? name;
  const prompt = loadFileIfExists(join(agentDir, 'agents', name, 'SOUL.md')) ?? description;
  const doc: Record<string, unknown> = {
    schemaVersion: 1,
    agentType: 'subagent',
    name,
    description,
    prompt,
  };
  const subModel = modelOverrides?.agents?.[name]?.model;
  if (subModel) {
    doc.active_model = subModel;
  }
  const delegationTriggers = config?.delegation?.triggers;
  if (delegationTriggers && delegationTriggers.length > 0) {
    doc.tools = delegationTriggers;
  }
  return { filename: `${name}.toml`, toml: serializeToml(doc) };
}

// ---------------------------------------------------------------------------
// .vibe/config.toml (EX-06)
// ---------------------------------------------------------------------------

function buildVibeConfig(
  manifest: AgentManifest,
  skills: VibeSkillExport[],
  modelOverrides?: ExportModelOverrides,
): string {
  const doc: Record<string, unknown> = {
    default_agent: manifest.name,
  };
  if (skills.length > 0) {
    doc.skill_paths = ['.vibe/skills'];
    doc.enabled_skills = skills.map(s => s.name);
  }
  const effectiveModel = resolveEffectiveModel(manifest, modelOverrides);
  if (effectiveModel?.model) {
    doc.model = { provider: effectiveModel.providerId ?? 'mistral', model: effectiveModel.model };
  }
  return serializeToml(doc);
}

// ---------------------------------------------------------------------------
// AGENTS.md instructions (EX-01, EX-04, EX-05)
// ---------------------------------------------------------------------------

function buildVibeInstructions(agentDir: string, manifest: AgentManifest): string {
  const parts: string[] = [];
  parts.push(`# ${manifest.name}`);
  parts.push(`${manifest.description}`);
  parts.push('');
  appendOptionalFile(parts, agentDir, 'SOUL.md');
  appendOptionalFile(parts, agentDir, 'RULES.md');
  appendOptionalFile(parts, agentDir, 'DUTIES.md');
  appendVibeSkillsDoc(parts, agentDir);
  appendVibeToolsDoc(parts, agentDir);
  appendVibeKnowledgeDoc(parts, agentDir);
  appendVibeComplianceDoc(parts, manifest);
  appendVibeMcpDoc(parts, manifest);
  return parts.join('\n').trimEnd() + '\n';
}

function appendOptionalFile(parts: string[], agentDir: string, file: string): void {
  const content = loadFileIfExists(join(agentDir, file));
  if (content) {
    parts.push(content);
    parts.push('');
  }
}

function appendVibeSkillsDoc(parts: string[], agentDir: string): void {
  const skillsDir = join(agentDir, 'skills');
  if (!existsSync(skillsDir)) return;
  const entries = readdirSync(skillsDir, { withFileTypes: true }).filter(e => e.isDirectory());
  if (entries.length === 0) return;
  parts.push('## Skills');
  parts.push('');
  for (const entry of entries) {
    appendVibeSkillEntry(parts, join(skillsDir, entry.name), entry.name);
  }
}

function appendVibeSkillEntry(parts: string[], skillDir: string, name: string): void {
  const skillMd = join(skillDir, 'SKILL.md');
  if (!existsSync(skillMd)) {
    warn(`Skipping skills/${name}: SKILL.md is missing required frontmatter.`);
    return;
  }
  parts.push(`### ${name}`);
  parts.push('');
  parts.push(readFileSync(skillMd, 'utf-8'));
  parts.push('');
}

function appendVibeToolsDoc(parts: string[], agentDir: string): void {
  const toolsDir = join(agentDir, 'tools');
  if (!existsSync(toolsDir)) return;
  const files = readdirSync(toolsDir).filter(f => f.endsWith('.yaml'));
  if (files.length === 0) return;
  parts.push('## Tools');
  parts.push('');
  for (const file of files) {
    appendVibeToolEntry(parts, join(toolsDir, file));
  }
}

/** Tool frontmatter shape loaded from a tools/*.yaml file. */
interface VibeToolYaml {
  name?: string;
  description?: string;
  input_schema?: Record<string, unknown>;
}

function appendVibeToolEntry(parts: string[], toolPath: string): void {
  try {
    appendVibeToolHeading(parts, loadVibeToolYaml(toolPath));
  } catch { /* skip malformed tools (MS-10: never hang) */ }
}

function loadVibeToolYaml(toolPath: string): VibeToolYaml {
  return yaml.load(readFileSync(toolPath, 'utf-8')) as VibeToolYaml;
}

function appendVibeToolHeading(parts: string[], toolConfig: VibeToolYaml): void {
  if (!toolConfig?.name) return;
  parts.push(`### ${toolConfig.name}`);
  appendVibeToolDescription(parts, toolConfig);
}

function appendVibeToolDescription(parts: string[], toolConfig: VibeToolYaml): void {
  if (toolConfig.description) parts.push(toolConfig.description);
  appendVibeToolSchema(parts, toolConfig);
}

function appendVibeToolSchema(parts: string[], toolConfig: VibeToolYaml): void {
  if (toolConfig.input_schema) {
    parts.push('', '```yaml', yaml.dump(toolConfig.input_schema).trimEnd(), '```');
  }
  parts.push('');
}

function appendVibeKnowledgeDoc(parts: string[], agentDir: string): void {
  const knowledgeDir = join(agentDir, 'knowledge');
  const indexPath = join(knowledgeDir, 'index.yaml');
  if (!existsSync(indexPath)) return;
  const index = yaml.load(readFileSync(indexPath, 'utf-8')) as {
    documents?: Array<{ path: string; always_load?: boolean }>;
  };
  const alwaysLoad = (index.documents ?? []).filter(d => d.always_load);
  if (alwaysLoad.length === 0) return;
  parts.push('## Knowledge');
  parts.push('');
  for (const doc of alwaysLoad) {
    appendVibeKnowledgeDocEntry(parts, knowledgeDir, doc.path);
  }
}

function appendVibeKnowledgeDocEntry(parts: string[], knowledgeDir: string, path: string): void {
  const content = loadFileIfExists(join(knowledgeDir, path));
  if (!content) return;
  parts.push(`### ${path}`);
  parts.push(content);
  parts.push('');
}

function appendVibeComplianceDoc(parts: string[], manifest: AgentManifest): void {
  if (!manifest.compliance) return;
  const constraints = buildComplianceSection(manifest.compliance);
  if (constraints) {
    parts.push(constraints);
    parts.push('');
  }
}

function appendVibeMcpDoc(parts: string[], manifest: AgentManifest): void {
  if (!manifest.mcp_servers || Object.keys(manifest.mcp_servers).length === 0) return; // EX-05
  parts.push(buildMcpServersMarkdown(manifest.mcp_servers)); // EX-04
  parts.push('');
}

// ---------------------------------------------------------------------------
// Bundle writer (used by the runner and tests; MS-02 validation before writes)
// ---------------------------------------------------------------------------

/** Write a VibeExport bundle into a target directory (must already exist). */
export function writeVibeBundle(exp: VibeExport, targetDir: string): void {
  const root = resolve(targetDir);
  validateVibeBundle(exp); // MS-02: all names validated BEFORE any file write
  writeFileSync(join(root, 'AGENTS.md'), exp.instructions, 'utf-8');
  const vibeDir = resolveWithin(root, '.vibe');
  mkdirSync(vibeDir, { recursive: true });
  writeFileSync(join(vibeDir, 'config.toml'), exp.config, 'utf-8');
  writeVibeMcp(exp, vibeDir);
  writeVibeSubagents(exp, vibeDir);
  writeVibeSkills(exp, vibeDir);
}

function validateVibeBundle(exp: VibeExport): void {
  for (const sub of exp.subagents) {
    assertSafeVibeName(sub.filename.replace(/\.toml$/, ''), 'subagent');
  }
  for (const skill of exp.skills) {
    assertSafeVibeName(skill.name, 'skill');
  }
}

function writeVibeMcp(exp: VibeExport, vibeDir: string): void {
  if (exp.mcp === null || Object.keys(exp.mcp).length === 0) return; // EX-05: omitted
  writeFileSync(join(vibeDir, 'mcp.json'), JSON.stringify({ mcpServers: exp.mcp }, null, 2) + '\n', 'utf-8');
}

function writeVibeSubagents(exp: VibeExport, vibeDir: string): void {
  for (const sub of exp.subagents) {
    const target = resolveWithin(vibeDir, join('agents', sub.filename));
    mkdirSync(join(vibeDir, 'agents'), { recursive: true });
    writeFileSync(target, sub.toml, 'utf-8');
  }
}

function writeVibeSkills(exp: VibeExport, vibeDir: string): void {
  for (const skill of exp.skills) {
    const target = resolveWithin(vibeDir, join('skills', skill.name));
    cpSync(skill.sourceDir, target, { recursive: true }); // frontmatter preserved verbatim (EX-03)
  }
}

// ---------------------------------------------------------------------------
// Native Vibe home export (standalone agents/prompts vs. Vibe plugins)
// ---------------------------------------------------------------------------

export type VibeExportMode = 'standalone' | 'plugin';

export interface VibeSkippedAsset {
  /** Source path (relative to agent dir) or manifest key (e.g. manifest:mcp_servers.foo). */
  source: string;
  reason: string;
}

export interface VibePluginMcpStdioServer {
  type: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface VibePluginMcpHttpServer {
  type: 'streamable-http';
  url: string;
  headers?: Record<string, string>;
}

export type VibePluginMcpServer = VibePluginMcpStdioServer | VibePluginMcpHttpServer;

export interface VibeChildClassification {
  name: string;
  displayName: string;
  description: string;
  instructions: string;
  delegationTriggers: string[];
}

export interface VibeKnowledgeExport {
  /** Lowercase kebab-case folder name under ai.mistral.vibe/knowledge/. */
  slug: string;
  /** Rendered KNOWLEDGE.md content with validated YAML frontmatter. */
  knowledgeMd: string;
}

export type VibeHookType = 'pre_tool' | 'post_tool' | 'post_agent';

export interface VibeHookExport {
  name: string;
  type: VibeHookType;
  command: string;
  match?: string;
  timeout?: number;
  strict?: boolean;
  description?: string;
}

export interface VibeHookScriptExport {
  /** Relative path under the plugin's hooks/ directory (e.g. "scripts/audit.sh"). */
  relPath: string;
  content: Buffer;
}

export interface VibeToolSkillExport {
  skillSlug: string;
  skillMd: string;
  scriptRelPath: string;
  scriptContent: Buffer;
}

export interface VibeComponentClassification {
  mode: VibeExportMode;
  lead: {
    name: string;
    displayName: string;
    description: string;
    model?: string;
    instructions: string;
    manifest: AgentManifest;
  };
  children: VibeChildClassification[];
  skills: VibeSkillExport[];
  mcpServers: Record<string, VibePluginMcpServer>;
  knowledge: VibeKnowledgeExport[];
  hooks: VibeHookExport[];
  hookScripts: VibeHookScriptExport[];
  toolSkills: VibeToolSkillExport[];
  skippedAssets: VibeSkippedAsset[];
}

export interface VibeInstallPlan {
  mode: VibeExportMode;
  leadName: string;
  pluginName?: string;
  toolNamespace?: string;
  skippedAssets: VibeSkippedAsset[];
  files: PlannedVibeFile[];
}

export interface VibeInstallOptions extends VibeInstallFilesOptions {
  vibeHome?: string;
  modelOverrides?: ExportModelOverrides;
}

export interface VibeInstallSummary {
  mode: VibeExportMode;
  vibeHome: string;
  leadName: string;
  pluginName?: string;
  toolNamespace?: string;
  skippedAssets: VibeSkippedAsset[];
  written: string[];
  overwritten: string[];
  skippedIdentical: string[];
}

const VIBE_PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const VIBE_MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
const VIBE_PLUGIN_NAME_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const VIBE_PLUGIN_COMPONENT_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const VIBE_RESERVED_NAMESPACES = new Set([
  'agent',
  'agents',
  'collaboration',
  'file_system',
  'process',
  'self',
  'skill',
  'subagent',
  'vibe',
]);

const MAX_VIBE_KNOWLEDGE_FOLDERS = 100;
const MAX_VIBE_KNOWLEDGE_BYTES = 256 * 1024;
const MAX_VIBE_HOOKS = 128;
const MAX_VIBE_HOOKS_BYTES = 64 * 1024;

const VIBE_DEFAULT_MODEL = 'mistral-medium-3.5';
const VIBE_NATIVE_MODELS = new Set([
  'mistral-medium-3.5',
  'mistral-vibe-cli-latest',
  'mistral-large-4-0',
]);

/**
 * Map an OpenGAP `model.preferred` string to a valid Mistral Vibe model alias/name.
 * Preserves native Vibe model IDs/aliases and falls back to `mistral-medium-3.5`
 * (alias for `mistral-vibe-cli-latest`) for absent or non-Vibe models.
 */
export function resolveVibeActiveModel(preferred?: string): string {
  const trimmed = preferred?.trim();
  if (!trimmed) return VIBE_DEFAULT_MODEL;
  if (
    VIBE_NATIVE_MODELS.has(trimmed) ||
    trimmed.startsWith('mistral-vibe-') ||
    trimmed.startsWith('devstral')
  ) {
    return trimmed;
  }
  return VIBE_DEFAULT_MODEL;
}

/**
 * Inspect an OpenGAP repository and classify its exportable Vibe components.
 * Parsed skills, translatable MCP servers, and on-demand knowledge trigger plugin export.
 */
export function classifyVibeExportComponents(
  dir: string,
  modelOverrides?: ExportModelOverrides,
): VibeComponentClassification {
  const agentDir = resolve(dir);
  const manifest = loadAgentManifest(agentDir);
  assertValidVibeAgentName(manifest.name, 'agent');

  const skippedAssets: VibeSkippedAsset[] = [];
  const skills = collectClassifiedSkills(agentDir, skippedAssets);
  const mcpServers = collectTranslatableMcpServers(agentDir, manifest, skippedAssets);
  const knowledge = collectClassifiedKnowledge(agentDir, skippedAssets);
  const { hooks, hookScripts } = collectClassifiedHooks(agentDir, skippedAssets);
  const existingSkillNames = new Set(skills.map((s) => s.name));
  const toolSkills = collectClassifiedTools(agentDir, existingSkillNames, skippedAssets);
  const children = collectClassifiedChildren(agentDir, manifest);

  const mode: VibeExportMode =
    skills.length > 0 ||
    Object.keys(mcpServers).length > 0 ||
    knowledge.length > 0 ||
    hooks.length > 0 ||
    toolSkills.length > 0
      ? 'plugin'
      : 'standalone';

  return {
    mode,
    lead: {
      name: manifest.name,
      displayName: formatDisplayName(manifest.name),
      description: manifest.description || manifest.name,
      model: modelOverrides?.lead?.model ?? resolveVibeActiveModel(manifest.model?.preferred),
      instructions: buildVibeInstructions(agentDir, manifest),
      manifest,
    },
    children,
    skills,
    mcpServers,
    knowledge,
    hooks,
    hookScripts,
    toolSkills,
    skippedAssets,
  };
}

function assertValidVibeAgentName(name: string, kind: string): void {
  assertSafeVibeName(name, kind);
  if (name.toLowerCase() === 'main') {
    throw new Error(`Invalid ${kind} name "${name}": "main" is reserved by Mistral Vibe.`);
  }
}

function formatDisplayName(name: string): string {
  return name
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function collectClassifiedSkills(
  agentDir: string,
  skippedAssets: VibeSkippedAsset[],
): VibeSkillExport[] {
  const skillsDir = join(agentDir, 'skills');
  if (!existsSync(skillsDir)) return [];
  const out: VibeSkillExport[] = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) continue;
    const sourceDir = join(skillsDir, entry.name);
    const skillMd = join(sourceDir, 'SKILL.md');
    if (!existsSync(skillMd)) {
      skippedAssets.push({
        source: `skills/${entry.name}`,
        reason: 'missing SKILL.md',
      });
      continue;
    }
    if (!vibeSkillParses(sourceDir)) {
      skippedAssets.push({
        source: `skills/${entry.name}/SKILL.md`,
        reason: 'SKILL.md is missing required frontmatter (name, description)',
      });
      continue;
    }
    out.push({ name: entry.name, sourceDir });
  }
  return out;
}

function collectClassifiedChildren(
  agentDir: string,
  manifest: AgentManifest,
): VibeChildClassification[] {
  if (!manifest.agents) return [];
  const out: VibeChildClassification[] = [];
  for (const [name, rawConfig] of Object.entries(manifest.agents)) {
    assertValidVibeAgentName(name, 'subagent');
    if (name === manifest.name) {
      throw new Error(
        `Duplicate agent name "${name}": child agent collides with lead agent destination.`,
      );
    }
    const config = rawConfig ?? {};
    const description = config.description?.trim() || name;
    const soul = loadFileIfExists(join(agentDir, 'agents', name, 'SOUL.md'));
    const triggers = (config.delegation?.triggers ?? []).filter(
      (t): t is string => typeof t === 'string' && t.trim().length > 0,
    );
    let instructions = (soul ?? description).trimEnd();
    if (triggers.length > 0) {
      instructions += `\n\n## Delegation Triggers\n\n${triggers.map((t) => `- ${t}`).join('\n')}`;
    }
    instructions += '\n';

    out.push({
      name,
      displayName: formatDisplayName(name),
      description,
      instructions,
      delegationTriggers: triggers,
    });
  }
  return out;
}

function collectTranslatableMcpServers(
  agentDir: string,
  manifest: AgentManifest,
  skippedAssets: VibeSkippedAsset[],
): Record<string, VibePluginMcpServer> {
  if (!manifest.mcp_servers) return {};
  const result: Record<string, VibePluginMcpServer> = {};

  for (const [name, raw] of Object.entries(manifest.mcp_servers)) {
    const rawAny = raw as Record<string, unknown>;
    const explicitTransport = rawAny.type ?? rawAny.transport;
    if (explicitTransport === 'sse') {
      skippedAssets.push({
        source: `manifest:mcp_servers.${name}`,
        reason: 'SSE transport is not supported in Vibe plugins',
      });
      continue;
    }

    if (raw.env && ('PLUGIN_ROOT' in raw.env || 'PLUGIN_DATA' in raw.env)) {
      skippedAssets.push({
        source: `manifest:mcp_servers.${name}`,
        reason: 'env cannot define reserved variables PLUGIN_ROOT or PLUGIN_DATA',
      });
      continue;
    }

    if (raw.command) {
      if (hasMissingLocalMcpAsset(agentDir, raw.command, raw.args)) {
        skippedAssets.push({
          source: `manifest:mcp_servers.${name}`,
          reason: 'local MCP command or asset path is not present in installed plugin root',
        });
        continue;
      }
      const entry: VibePluginMcpStdioServer = {
        type: 'stdio',
        command: raw.command,
      };
      if (raw.args && raw.args.length > 0) entry.args = raw.args;
      if (raw.env && Object.keys(raw.env).length > 0) entry.env = raw.env;
      result[name] = entry;
      continue;
    }

    if (raw.url) {
      const entry: VibePluginMcpHttpServer = {
        type: 'streamable-http',
        url: raw.url,
      };
      if (raw.headers && Object.keys(raw.headers).length > 0) entry.headers = raw.headers;
      result[name] = entry;
      continue;
    }

    skippedAssets.push({
      source: `manifest:mcp_servers.${name}`,
      reason: 'MCP server entry is missing both command and url',
    });
  }

  return result;
}

function hasMissingLocalMcpAsset(
  _agentDir: string,
  command: string,
  args?: string[],
): boolean {
  if (isPluginRelativeReference(command)) {
    return true;
  }
  for (const arg of args ?? []) {
    if (isPluginRelativeReference(arg)) {
      return true;
    }
  }
  return false;
}

function isPluginRelativeReference(value: string): boolean {
  if (value.includes('${PLUGIN_ROOT}') || value.includes('${PLUGIN_DATA}')) {
    return true;
  }
  if (value.startsWith('./') || value.startsWith('../')) {
    return true;
  }
  // A relative path with directory separators (not an npm package scope like @org/pkg and not absolute)
  if (!value.startsWith('/') && !value.startsWith('@') && (value.includes('/') || value.includes('\\'))) {
    return true;
  }
  return false;
}

interface OpenGapHookEntry {
  script?: string;
  description?: string;
  timeout?: number;
  fail_open?: boolean;
  match?: string;
}

const OPENGAP_TO_VIBE_HOOK_TYPE: Record<string, VibeHookType> = {
  pre_tool_use: 'pre_tool',
  post_tool_use: 'post_tool',
  post_response: 'post_agent',
};

function collectClassifiedHooks(
  agentDir: string,
  skippedAssets: VibeSkippedAsset[],
): { hooks: VibeHookExport[]; hookScripts: VibeHookScriptExport[] } {
  const hooksDir = join(agentDir, 'hooks');
  if (!existsSync(hooksDir)) return { hooks: [], hookScripts: [] };

  const hooksYamlPath = join(hooksDir, 'hooks.yaml');
  const hooks: VibeHookExport[] = [];
  const hookScripts: VibeHookScriptExport[] = [];
  const copiedScripts = new Set<string>();
  const usedNames = new Set<string>();

  if (existsSync(hooksYamlPath)) {
    let parsed: { hooks?: Record<string, OpenGapHookEntry[]> } | undefined;
    try {
      parsed = yaml.load(readFileSync(hooksYamlPath, 'utf-8')) as {
        hooks?: Record<string, OpenGapHookEntry[]>;
      };
    } catch {
      skippedAssets.push({
        source: 'hooks/hooks.yaml',
        reason: 'malformed YAML in hooks/hooks.yaml',
      });
    }

    for (const [event, entries] of Object.entries(parsed?.hooks ?? {})) {
      if (!Array.isArray(entries)) continue;
      const vibeType = OPENGAP_TO_VIBE_HOOK_TYPE[event];
      for (const entry of entries) {
        if (!vibeType) {
          const suffix = entry?.script ? ` (${entry.script})` : '';
          skippedAssets.push({
            source: `hooks/hooks.yaml:${event}`,
            reason: `OpenGAP hook event "${event}"${suffix} has no Mistral Vibe HookType equivalent`,
          });
          continue;
        }
        if (!entry?.script || typeof entry.script !== 'string') {
          skippedAssets.push({
            source: `hooks/hooks.yaml:${event}`,
            reason: 'hook entry is missing script path',
          });
          continue;
        }
        let scriptAbs: string;
        try {
          scriptAbs = resolveWithin(hooksDir, entry.script);
        } catch {
          skippedAssets.push({
            source: `hooks/hooks.yaml:${event}`,
            reason: `hook script escapes hooks/: ${entry.script}`,
          });
          continue;
        }
        if (!existsSync(scriptAbs) || lstatSync(scriptAbs).isSymbolicLink() || !lstatSync(scriptAbs).isFile()) {
          skippedAssets.push({
            source: `hooks/${entry.script}`,
            reason: 'hook script is missing or a symlink',
          });
          continue;
        }
        if (hooks.length >= MAX_VIBE_HOOKS) {
          skippedAssets.push({
            source: `hooks/hooks.yaml:${event}`,
            reason: `exceeds Vibe limit of ${MAX_VIBE_HOOKS} hooks`,
          });
          continue;
        }

        const relScript = relative(hooksDir, scriptAbs).replace(/\\/g, '/');
        if (!copiedScripts.has(relScript)) {
          copiedScripts.add(relScript);
          hookScripts.push({
            relPath: relScript,
            content: readFileSync(scriptAbs),
          });
        }

        const baseName = `${vibeType}-${basename(relScript).replace(/\.[^.]+$/, '')}`
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '');
        let hookName = baseName || vibeType;
        let idx = 2;
        while (usedNames.has(hookName)) {
          hookName = `${baseName}-${idx++}`;
        }
        usedNames.add(hookName);

        const command = formatHookCommand(relScript);
        const hookExport: VibeHookExport = {
          name: hookName,
          type: vibeType,
          command,
        };
        if (entry.match && entry.match.trim()) hookExport.match = entry.match.trim();
        if (typeof entry.timeout === 'number' && Number.isFinite(entry.timeout) && entry.timeout > 0) {
          hookExport.timeout = entry.timeout;
        }
        if (vibeType !== 'post_agent' && entry.fail_open === false) {
          hookExport.strict = true;
        }
        if (entry.description && entry.description.trim()) {
          hookExport.description = entry.description.trim();
        }
        hooks.push(hookExport);
      }
    }

    if (hooks.length > 0) {
      const hooksToml = renderVibeHooksToml(hooks);
      if (Buffer.byteLength(hooksToml, 'utf-8') > MAX_VIBE_HOOKS_BYTES) {
        skippedAssets.push({
          source: 'hooks/hooks.yaml',
          reason: 'rendered hooks.toml exceeds Vibe 64 KiB limit',
        });
        return { hooks: [], hookScripts: [] };
      }
    }
  }

  for (const rel of listFilesRecursiveWithSymlinks(hooksDir)) {
    if (rel === 'hooks.yaml') continue;
    if (copiedScripts.has(rel)) continue;
    skippedAssets.push({
      source: `hooks/${rel}`,
      reason: 'unreferenced or unsupported hook file (not used by a translated Vibe hook)',
    });
  }

  return { hooks, hookScripts };
}

function formatHookCommand(relScript: string): string {
  const normalized = relScript.replace(/\\/g, '/');
  if (normalized.endsWith('.sh')) return `sh hooks/${normalized}`;
  if (normalized.endsWith('.py')) return `python3 hooks/${normalized}`;
  return `./hooks/${normalized}`;
}

function renderVibeHooksToml(hooks: VibeHookExport[]): string {
  const blocks: string[] = [];
  for (const h of hooks) {
    const lines = [
      '[[hooks]]',
      `name = ${formatTomlValue(h.name)}`,
      `type = ${formatTomlValue(h.type)}`,
      `command = ${formatTomlValue(h.command)}`,
    ];
    if (h.match !== undefined) lines.push(`match = ${formatTomlValue(h.match)}`);
    if (h.timeout !== undefined) lines.push(`timeout = ${formatTomlValue(h.timeout)}`);
    if (h.strict !== undefined) lines.push(`strict = ${formatTomlValue(h.strict)}`);
    if (h.description !== undefined) lines.push(`description = ${formatTomlValue(h.description)}`);
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n') + '\n';
}

interface OpenGapToolYaml {
  name?: string;
  description?: string;
  input_schema?: Record<string, unknown>;
  implementation?: {
    type?: string;
    path?: string;
    runtime?: string;
    timeout?: number;
  };
}

function collectClassifiedTools(
  agentDir: string,
  existingSkillNames: Set<string>,
  skippedAssets: VibeSkippedAsset[],
): VibeToolSkillExport[] {
  const toolsDir = join(agentDir, 'tools');
  if (!existsSync(toolsDir)) return [];

  const out: VibeToolSkillExport[] = [];
  const yamlFiles = readdirSync(toolsDir)
    .filter((f) => f.endsWith('.yaml') || f.endsWith('.yml'))
    .sort();

  for (const file of yamlFiles) {
    const filePath = join(toolsDir, file);
    let parsed: OpenGapToolYaml | undefined;
    try {
      parsed = yaml.load(readFileSync(filePath, 'utf-8')) as OpenGapToolYaml;
    } catch {
      skippedAssets.push({
        source: `tools/${file}`,
        reason: 'malformed tool YAML',
      });
      continue;
    }
    if (!parsed?.name) continue;

    // Declarative schema-only tools stay folded into prompts/<lead>.md without a warning.
    if (parsed.implementation?.type !== 'script' || !parsed.implementation.path) {
      continue;
    }

    const scriptPath = resolveToolScriptPath(toolsDir, agentDir, parsed.implementation.path);
    if (!scriptPath) {
      skippedAssets.push({
        source: `tools/${file}`,
        reason: `referenced tool script "${parsed.implementation.path}" is missing or escapes the repository`,
      });
      continue;
    }

    const baseSlug = normalizeKnowledgeSlug(`tool-${parsed.name}`) ?? normalizeKnowledgeSlug(parsed.name);
    if (!baseSlug) {
      skippedAssets.push({
        source: `tools/${file}`,
        reason: `cannot derive valid Vibe skill name from tool "${parsed.name}"`,
      });
      continue;
    }
    let skillSlug = baseSlug;
    let suffix = 2;
    while (existingSkillNames.has(skillSlug)) {
      skillSlug = `${baseSlug.slice(0, 60)}-${suffix++}`;
    }
    existingSkillNames.add(skillSlug);

    const scriptName = basename(scriptPath);
    const scriptRelPath = join('scripts', scriptName);
    const runtime = parsed.implementation.runtime?.trim() || (scriptName.endsWith('.py') ? 'python3' : 'sh');
    const desc = (parsed.description?.trim() || `Run ${parsed.name} tool script`).slice(0, 300);

    const bodyParts = [
      `# ${parsed.name}`,
      '',
      desc,
      '',
      '## Invocation',
      '',
      '```bash',
      `${runtime} scripts/${scriptName}`,
      '```',
    ];
    if (parsed.input_schema) {
      bodyParts.push('', '## Input Schema', '', '```yaml', yaml.dump(parsed.input_schema).trimEnd(), '```');
    }
    const fm = yaml.dump({ name: skillSlug, description: desc }, { lineWidth: -1 }).trimEnd();
    const skillMd = `---\n${fm}\n---\n\n${bodyParts.join('\n')}\n`;

    out.push({
      skillSlug,
      skillMd,
      scriptRelPath,
      scriptContent: readFileSync(scriptPath),
    });
  }

  return out;
}

function resolveToolScriptPath(toolsDir: string, agentDir: string, relPath: string): string | null {
  for (const base of [toolsDir, agentDir]) {
    try {
      const candidate = resolveWithin(base, relPath);
      if (existsSync(candidate) && !lstatSync(candidate).isSymbolicLink() && lstatSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      /* try next base */
    }
  }
  return null;
}

interface KnowledgeIndexDoc {
  path: string;
  always_load?: boolean;
  description?: string;
  tags?: string[];
}

function collectClassifiedKnowledge(
  agentDir: string,
  skippedAssets: VibeSkippedAsset[],
): VibeKnowledgeExport[] {
  const knowledgeDir = join(agentDir, 'knowledge');
  if (!existsSync(knowledgeDir)) return [];

  const indexEntries = loadKnowledgeIndexMap(knowledgeDir);
  const out: VibeKnowledgeExport[] = [];
  const seenSlugs = new Set<string>();

  for (const rel of listFilesRecursiveWithSymlinks(knowledgeDir)) {
    if (rel === 'index.yaml') continue;
    const fullPath = join(knowledgeDir, rel);
    if (lstatSync(fullPath).isSymbolicLink()) {
      skippedAssets.push({
        source: `knowledge/${rel}`,
        reason: 'symlinks are not allowed in Vibe plugin knowledge directories',
      });
      continue;
    }
    const indexDoc = indexEntries.get(rel);
    if (indexDoc?.always_load) {
      continue; // Folded into lead instructions by buildVibeInstructions
    }
    if (!rel.toLowerCase().endsWith('.md')) {
      skippedAssets.push({
        source: `knowledge/${rel}`,
        reason: 'only Markdown (.md) knowledge files are translated to Vibe KNOWLEDGE.md',
      });
      continue;
    }
    if (out.length >= MAX_VIBE_KNOWLEDGE_FOLDERS) {
      skippedAssets.push({
        source: `knowledge/${rel}`,
        reason: `exceeds Vibe limit of ${MAX_VIBE_KNOWLEDGE_FOLDERS} knowledge folders`,
      });
      continue;
    }

    const rawName =
      basename(rel).toUpperCase() === 'KNOWLEDGE.MD' && rel.includes('/')
        ? rel.split('/').slice(-2, -1)[0]
        : rel.replace(/\.md$/i, '').replace(/\//g, '-');
    const slug = normalizeKnowledgeSlug(rawName);
    if (!slug) {
      skippedAssets.push({
        source: `knowledge/${rel}`,
        reason: 'cannot derive a valid kebab-case Vibe knowledge folder name',
      });
      continue;
    }
    if (seenSlugs.has(slug)) {
      skippedAssets.push({
        source: `knowledge/${rel}`,
        reason: `duplicate Vibe knowledge slug "${slug}"`,
      });
      continue;
    }

    const rawContent = readFileSync(fullPath, 'utf-8');
    const knowledgeMd = renderVibeKnowledgeMd(slug, rawContent, indexDoc);
    if (Buffer.byteLength(knowledgeMd, 'utf-8') > MAX_VIBE_KNOWLEDGE_BYTES) {
      skippedAssets.push({
        source: `knowledge/${rel}`,
        reason: 'exceeds Vibe 256 KB KNOWLEDGE.md limit',
      });
      continue;
    }

    seenSlugs.add(slug);
    out.push({ slug, knowledgeMd });
  }

  return out;
}

function loadKnowledgeIndexMap(knowledgeDir: string): Map<string, KnowledgeIndexDoc> {
  const map = new Map<string, KnowledgeIndexDoc>();
  const indexPath = join(knowledgeDir, 'index.yaml');
  if (!existsSync(indexPath)) return map;
  try {
    const parsed = yaml.load(readFileSync(indexPath, 'utf-8')) as {
      documents?: KnowledgeIndexDoc[];
    };
    for (const doc of parsed?.documents ?? []) {
      if (doc?.path) map.set(doc.path, doc);
    }
  } catch {
    /* ignore malformed index.yaml */
  }
  return map;
}

function normalizeKnowledgeSlug(raw: string): string | null {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/--+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return slug && VIBE_PLUGIN_COMPONENT_RE.test(slug) ? slug : null;
}

function renderVibeKnowledgeMd(
  slug: string,
  rawContent: string,
  indexDoc?: KnowledgeIndexDoc,
): string {
  const { frontmatter, body } = splitYamlFrontmatter(rawContent);
  const displayName = deriveKnowledgeDisplayName(slug, frontmatter, body);
  const description = deriveKnowledgeDescription(displayName, frontmatter, indexDoc, body);

  const meta: Record<string, string> = {
    name: slug,
    description,
    display_name: displayName,
  };
  if (typeof frontmatter.icon === 'string' && frontmatter.icon.trim().length > 0 && frontmatter.icon.trim().length <= 16) {
    meta.icon = frontmatter.icon.trim();
  }

  const fmYaml = yaml.dump(meta, { lineWidth: -1 }).trimEnd();
  const cleanBody = body.trimStart();
  return `---\n${fmYaml}\n---\n\n${cleanBody.endsWith('\n') ? cleanBody : `${cleanBody}\n`}`;
}

function splitYamlFrontmatter(content: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { frontmatter: {}, body: content };
  try {
    const parsed = yaml.load(match[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { frontmatter: parsed as Record<string, unknown>, body: match[2] };
    }
  } catch {
    /* treat as body if frontmatter is invalid YAML */
  }
  return { frontmatter: {}, body: content };
}

function deriveKnowledgeDisplayName(
  slug: string,
  frontmatter: Record<string, unknown>,
  body: string,
): string {
  if (typeof frontmatter.display_name === 'string' && frontmatter.display_name.trim().length > 0) {
    return frontmatter.display_name.trim().slice(0, 100);
  }
  const headingMatch = body.match(/^#\s+(.+)$/m);
  if (headingMatch?.[1]?.trim()) {
    return headingMatch[1].trim().slice(0, 100);
  }
  return formatDisplayName(slug).slice(0, 100);
}

function deriveKnowledgeDescription(
  displayName: string,
  frontmatter: Record<string, unknown>,
  indexDoc: KnowledgeIndexDoc | undefined,
  body: string,
): string {
  const candidates: string[] = [];
  if (typeof frontmatter.description === 'string') candidates.push(frontmatter.description);
  if (typeof indexDoc?.description === 'string') candidates.push(indexDoc.description);

  const firstParagraph = body
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.trim())
    .find((block) => block.length > 0 && !block.startsWith('#') && !block.startsWith('```'));
  if (firstParagraph) candidates.push(firstParagraph.replace(/\s+/g, ' '));

  if (indexDoc?.tags && indexDoc.tags.length > 0) {
    candidates.push(`${displayName} (${indexDoc.tags.join(', ')})`);
  }
  candidates.push(`Reference knowledge for ${displayName}`);

  for (const raw of candidates) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (clean.length >= 5) {
      return clean.length > 300 ? `${clean.slice(0, 297).trimEnd()}...` : clean;
    }
  }
  return `Reference knowledge for ${displayName}`.slice(0, 300);
}

function listFilesRecursiveWithSymlinks(rootDir: string, prefix = ''): string[] {
  const out: string[] = [];
  const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(rootDir, entry.name);
    if (entry.isSymbolicLink() || entry.isFile()) {
      out.push(rel);
    } else if (entry.isDirectory()) {
      out.push(...listFilesRecursiveWithSymlinks(full, rel));
    }
  }
  return out;
}

function listFilesRecursive(rootDir: string, prefix = ''): string[] {
  const out: string[] = [];
  const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * Build the complete in-memory destination file list for a Vibe home install.
 */
export function planVibeInstall(dir: string, modelOverrides?: ExportModelOverrides): VibeInstallPlan {
  const classified = classifyVibeExportComponents(dir, modelOverrides);
  const files: PlannedVibeFile[] = [];

  if (classified.mode === 'standalone') {
    files.push(...renderStandaloneFiles(classified));
    return {
      mode: 'standalone',
      leadName: classified.lead.name,
      skippedAssets: classified.skippedAssets,
      files,
    };
  }

  const pluginName = normalizeVibePluginName(classified.lead.name);
  const toolNamespace = deriveVibeToolNamespace(pluginName);
  files.push(...renderPluginFiles(classified, pluginName, toolNamespace));

  return {
    mode: 'plugin',
    leadName: classified.lead.name,
    pluginName,
    toolNamespace,
    skippedAssets: classified.skippedAssets,
    files,
  };
}

function renderStandaloneFiles(classified: VibeComponentClassification): PlannedVibeFile[] {
  const files: PlannedVibeFile[] = [];
  const { lead, children } = classified;

  files.push(
    renderStandaloneAgentToml(lead.name, {
      displayName: lead.displayName,
      description: lead.description,
      systemPromptId: lead.name,
      activeModel: lead.model,
    }),
    {
      relPath: join('prompts', `${lead.name}.md`),
      content: Buffer.from(lead.instructions, 'utf-8'),
    },
  );

  for (const child of children) {
    files.push(
      renderStandaloneAgentToml(child.name, {
        agentType: 'subagent',
        displayName: child.displayName,
        description: child.description,
        systemPromptId: child.name,
        activeModel: lead.model,
      }),
      {
        relPath: join('prompts', `${child.name}.md`),
        content: Buffer.from(child.instructions, 'utf-8'),
      },
    );
  }

  return files;
}

function renderStandaloneAgentToml(
  name: string,
  opts: {
    agentType?: 'agent' | 'subagent';
    displayName: string;
    description: string;
    systemPromptId: string;
    activeModel?: string;
  },
): PlannedVibeFile {
  const doc: Record<string, unknown> = {};
  if (opts.agentType) doc.agent_type = opts.agentType;
  doc.display_name = opts.displayName;
  doc.description = opts.description;
  doc.system_prompt_id = opts.systemPromptId;
  if (opts.activeModel) doc.active_model = opts.activeModel;
  return {
    relPath: join('agents', `${name}.toml`),
    content: Buffer.from(serializeToml(doc), 'utf-8'),
  };
}

function renderPluginFiles(
  classified: VibeComponentClassification,
  pluginName: string,
  toolNamespace: string,
): PlannedVibeFile[] {
  const files: PlannedVibeFile[] = [];
  const pluginRelRoot = join('plugins', pluginName);
  const { lead, children, skills, mcpServers } = classified;

  // 1. Companion lead config + prompt (with namespaced subagent references when children exist)
  let leadPrompt = lead.instructions;
  if (children.length > 0) {
    const subagentLines = children.map(
      (c) => `- \`${toolNamespace}:${c.name}\`: ${c.description}`,
    );
    leadPrompt =
      leadPrompt.trimEnd() + `\n\n## Subagents\n\n${subagentLines.join('\n')}\n`;
  }
  files.push(
    renderStandaloneAgentToml(lead.name, {
      displayName: lead.displayName,
      description: lead.description,
      systemPromptId: lead.name,
      activeModel: lead.model,
    }),
    {
      relPath: join('prompts', `${lead.name}.md`),
      content: Buffer.from(leadPrompt, 'utf-8'),
    },
  );

  // 2. plugin.json (Agent Plugins 1.0 + ai.mistral.vibe extension)
  const manifestObj: Record<string, unknown> = {
    $schema: VIBE_PLUGIN_SCHEMA,
    name: pluginName,
  };
  if (lead.manifest.version) manifestObj.version = lead.manifest.version;
  if (lead.manifest.description) manifestObj.description = lead.manifest.description;
  if (lead.manifest.author) manifestObj.author = { name: lead.manifest.author };
  if (lead.manifest.license) manifestObj.license = lead.manifest.license;
  if (lead.manifest.tags && lead.manifest.tags.length > 0) {
    manifestObj.keywords = lead.manifest.tags;
  }
  manifestObj.extensions = {
    'ai.mistral.vibe': {
      schemaVersion: 1,
      displayName: lead.displayName.slice(0, 100),
      toolNamespace,
    },
  };
  files.push({
    relPath: join(pluginRelRoot, 'plugin.json'),
    content: Buffer.from(JSON.stringify(manifestObj, null, 2) + '\n', 'utf-8'),
  });

  // 3. Skills (including script-backed tool skills)
  for (const skill of skills) {
    assertSafeVibeName(skill.name, 'skill');
    files.push(...collectSkillTreeFiles(pluginRelRoot, skill.name, skill.sourceDir));
  }
  for (const toolSkill of classified.toolSkills) {
    files.push(
      {
        relPath: join(pluginRelRoot, 'skills', toolSkill.skillSlug, 'SKILL.md'),
        content: Buffer.from(toolSkill.skillMd, 'utf-8'),
      },
      {
        relPath: join(pluginRelRoot, 'skills', toolSkill.skillSlug, toolSkill.scriptRelPath),
        content: toolSkill.scriptContent,
      },
    );
  }

  // 4. mcp.json
  if (Object.keys(mcpServers).length > 0) {
    files.push({
      relPath: join(pluginRelRoot, 'mcp.json'),
      content: Buffer.from(
        JSON.stringify({ $schema: VIBE_MCP_SCHEMA, mcpServers }, null, 2) + '\n',
        'utf-8',
      ),
    });
  }

  // 5. Plugin hooks under ai.mistral.vibe/hooks.toml + copied hook scripts
  if (classified.hooks.length > 0) {
    files.push({
      relPath: join(pluginRelRoot, 'ai.mistral.vibe', 'hooks.toml'),
      content: Buffer.from(renderVibeHooksToml(classified.hooks), 'utf-8'),
    });
    for (const script of classified.hookScripts) {
      files.push({
        relPath: join(pluginRelRoot, 'hooks', script.relPath),
        content: script.content,
      });
    }
  }

  // 6. Plugin knowledge under ai.mistral.vibe/knowledge/<slug>/KNOWLEDGE.md
  for (const item of classified.knowledge) {
    files.push({
      relPath: join(pluginRelRoot, 'ai.mistral.vibe', 'knowledge', item.slug, 'KNOWLEDGE.md'),
      content: Buffer.from(item.knowledgeMd, 'utf-8'),
    });
  }

  // 6. Plugin subagents under ai.mistral.vibe/agents/<name>.toml (Vibe 3.0.4 snake_case schema)
  for (const child of children) {
    if (!VIBE_PLUGIN_COMPONENT_RE.test(child.name)) {
      throw new Error(
        `Invalid plugin subagent name "${child.name}": must be lowercase kebab-case matching ${VIBE_PLUGIN_COMPONENT_RE}.`,
      );
    }
    const childToml = serializeToml({
      schema_version: 1,
      agent_type: 'subagent',
      display_name: child.displayName.slice(0, 100),
      description: child.description.slice(0, 300),
      active_model: lead.model,
      instructions: child.instructions.slice(0, 65536),
    });
    files.push({
      relPath: join(pluginRelRoot, 'ai.mistral.vibe', 'agents', `${child.name}.toml`),
      content: Buffer.from(childToml, 'utf-8'),
    });
  }

  return files;
}

export function normalizeVibePluginName(rawName: string): string {
  const normalized = rawName
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/--+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 64)
    .replace(/[.-]+$/g, '');
  if (!normalized || !VIBE_PLUGIN_NAME_RE.test(normalized)) {
    throw new Error(
      `Cannot derive a valid Vibe plugin name from "${rawName}" (must match ${VIBE_PLUGIN_NAME_RE}).`,
    );
  }
  return normalized;
}

export function deriveVibeToolNamespace(pluginName: string): string {
  const parts = pluginName.split(/[^A-Za-z0-9_$]+/).filter(Boolean);
  let ns = parts
    .map((p, idx) => (idx === 0 ? p.toLowerCase() : p.charAt(0).toUpperCase() + p.slice(1)))
    .join('');
  if (!ns || !/^[A-Za-z_$]/.test(ns)) {
    ns = `p_${ns}`;
  }
  if (VIBE_RESERVED_NAMESPACES.has(ns)) {
    ns = `${ns}Plugin`;
  }
  return ns;
}

/**
 * Install an OpenGAP agent repository into the user's Vibe home (standalone or plugin),
 * preflighting all destinations for conflicts before writing anything.
 */
export function installVibeExport(
  dir: string,
  options: VibeInstallOptions = {},
): VibeInstallSummary {
  const plan = planVibeInstall(dir, options.modelOverrides);
  const vibeHome = options.vibeHome ? resolve(options.vibeHome) : resolveVibeHome();
  const result = installPlannedVibeFiles(vibeHome, plan.files, {
    force: options.force,
    writeFileFn: options.writeFileFn,
  });
  return {
    mode: plan.mode,
    vibeHome: result.vibeHome,
    leadName: plan.leadName,
    pluginName: plan.pluginName,
    toolNamespace: plan.toolNamespace,
    skippedAssets: plan.skippedAssets,
    written: result.written,
    overwritten: result.overwritten,
    skippedIdentical: result.skippedIdentical,
  };
}
