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
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import yaml from 'js-yaml';
import { loadAgentManifest, loadFileIfExists, type AgentManifest } from '../utils/loader.js';
import { parseSkillMd } from '../utils/skill-loader.js';
import { buildComplianceSection, buildMcpServersConfig, buildMcpServersMarkdown } from './shared.js';
import { serializeToml } from '../utils/toml.js';
import { warn } from '../utils/format.js';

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
export function exportToVibe(dir: string): VibeExport {
  const agentDir = resolve(dir);
  const manifest = loadAgentManifest(agentDir);
  const skills = collectVibeSkills(agentDir);
  return {
    instructions: buildVibeInstructions(agentDir, manifest),
    config: buildVibeConfig(manifest, skills),
    mcp: buildMcpServersConfig(manifest.mcp_servers),
    subagents: buildVibeSubagents(agentDir, manifest),
    skills,
  };
}

/**
 * Export as a single delimited string (for `gitagent export -f vibe`).
 * Every section header is machine-findable with "# === <path> ===".
 */
export function exportToVibeString(dir: string): string {
  const exp = exportToVibe(dir);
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

function buildVibeSubagents(agentDir: string, manifest: AgentManifest): VibeSubagentExport[] {
  if (!manifest.agents) return [];
  const out: VibeSubagentExport[] = [];
  for (const [name, config] of Object.entries(manifest.agents)) {
    out.push(buildVibeSubagent(agentDir, name, config ?? {}));
  }
  return out;
}

function buildVibeSubagent(
  agentDir: string,
  name: string,
  config: NonNullable<AgentManifest['agents']>[string],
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
  const delegationTriggers = config?.delegation?.triggers;
  if (delegationTriggers && delegationTriggers.length > 0) {
    doc.tools = delegationTriggers;
  }
  return { filename: `${name}.toml`, toml: serializeToml(doc) };
}

// ---------------------------------------------------------------------------
// .vibe/config.toml (EX-06)
// ---------------------------------------------------------------------------

function buildVibeConfig(manifest: AgentManifest, skills: VibeSkillExport[]): string {
  const doc: Record<string, unknown> = {
    default_agent: manifest.name,
  };
  if (skills.length > 0) {
    doc.skill_paths = ['.vibe/skills'];
    doc.enabled_skills = skills.map(s => s.name);
  }
  if (manifest.model?.preferred) {
    doc.model = { provider: 'mistral', model: manifest.model.preferred };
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
