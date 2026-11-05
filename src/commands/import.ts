import { Command } from 'commander';
import { existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync, cpSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import yaml from 'js-yaml';
import { error, heading, info, success, warn } from '../utils/format.js';
import { readCursorRules } from '../adapters/cursor.js';
import { assertSafeVibeName } from '../adapters/vibe.js';
import { parseToml } from '../utils/toml.js';

interface ImportOptions {
  from: string;
  dir: string;
}

function importFromClaude(sourcePath: string, targetDir: string): void {
  const sourceDir = resolve(sourcePath);

  // Look for CLAUDE.md
  const claudeMdPath = join(sourceDir, 'CLAUDE.md');
  if (!existsSync(claudeMdPath)) {
    throw new Error('CLAUDE.md not found in source directory');
  }

  const claudeMd = readFileSync(claudeMdPath, 'utf-8');

  // Create agent.yaml
  const dirName = basename(sourceDir);
  const agentYaml = {
    spec_version: '0.1.0',
    name: dirName.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
    version: '0.1.0',
    description: `Imported from Claude Code project: ${dirName}`,
    model: { preferred: 'claude-sonnet-4-5-20250929' },
    skills: [] as string[],
    tools: [] as string[],
  };

  // Check for .claude directory with skills
  const claudeSkillsDir = join(sourceDir, '.claude', 'skills');
  if (existsSync(claudeSkillsDir)) {
    const skills = readdirSync(claudeSkillsDir, { withFileTypes: true });
    for (const entry of skills) {
      if (entry.isDirectory()) {
        agentYaml.skills.push(entry.name);
        const skillDir = join(targetDir, 'skills', entry.name);
        mkdirSync(skillDir, { recursive: true });

        // Copy skill files
        const skillFiles = readdirSync(join(claudeSkillsDir, entry.name));
        for (const file of skillFiles) {
          const content = readFileSync(join(claudeSkillsDir, entry.name, file), 'utf-8');
          writeFileSync(join(skillDir, file === `${entry.name}.md` ? 'SKILL.md' : file), content);
        }
        success(`Imported skill: ${entry.name}`);
      }
    }
  }

  // Write agent.yaml
  writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(agentYaml), 'utf-8');
  success('Created agent.yaml');

  // Convert CLAUDE.md to SOUL.md + RULES.md
  const sections = parseSections(claudeMd);
  let soulContent = '# Soul\n\n';
  let rulesContent = '# Rules\n\n';

  for (const [title, content] of sections) {
    const lower = title.toLowerCase();
    if (lower.includes('identity') || lower.includes('personality') || lower.includes('style') || lower.includes('about')) {
      soulContent += `## ${title}\n${content}\n\n`;
    } else if (lower.includes('rule') || lower.includes('constraint') || lower.includes('never') || lower.includes('always') || lower.includes('must')) {
      rulesContent += `## ${title}\n${content}\n\n`;
    } else {
      // Default to SOUL.md
      soulContent += `## ${title}\n${content}\n\n`;
    }
  }

  if (sections.length === 0) {
    soulContent += claudeMd;
  }

  writeFileSync(join(targetDir, 'SOUL.md'), soulContent, 'utf-8');
  success('Created SOUL.md');
  writeFileSync(join(targetDir, 'RULES.md'), rulesContent, 'utf-8');
  success('Created RULES.md');
}

function importFromCursor(sourcePath: string, targetDir: string): void {
  const sourceDir = resolve(sourcePath);

  const dirName = basename(sourceDir);
  const agentName = dirName.toLowerCase().replace(/[^a-z0-9-]/g, '-');

  // --- Enhanced import: read .cursor/rules/*.mdc first ---
  const mdcRules = readCursorRules(sourceDir);

  if (mdcRules.length > 0) {
    info(`Found ${mdcRules.length} rule(s) in .cursor/rules/`);

    // Separate global (alwaysApply) rules from skill rules
    const globalRules = mdcRules.filter(r => r.parsed.frontmatter.alwaysApply === true);
    const skillRules = mdcRules.filter(r => r.parsed.frontmatter.alwaysApply !== true);

    // Build SOUL.md from global alwaysApply rules
    if (globalRules.length > 0) {
      const soulParts: string[] = [`# Soul — imported from Cursor rules\n`];
      for (const rule of globalRules) {
        if (rule.parsed.body) {
          soulParts.push(rule.parsed.body);
          soulParts.push('');
        }
      }
      writeFileSync(join(targetDir, 'SOUL.md'), soulParts.join('\n').trimEnd() + '\n', 'utf-8');
      success(`Created SOUL.md (from ${globalRules.length} alwaysApply rule(s))`);
    }

    // Convert scoped skill rules to skills/
    const skillNames: string[] = [];
    for (const rule of skillRules) {
      const skillName = rule.filename.replace(/\.mdc$/, '');
      const skillDir = join(targetDir, 'skills', skillName);
      mkdirSync(skillDir, { recursive: true });

      // Build SKILL.md frontmatter
      const fm: Record<string, unknown> = {
        name: skillName,
        description: rule.parsed.frontmatter.description ?? `Imported from .cursor/rules/${rule.filename}`,
      };

      // Carry globs into metadata for round-trip fidelity
      const globs = rule.parsed.frontmatter.globs;
      if (globs) {
        const globStr = Array.isArray(globs) ? globs.join(' ') : globs;
        fm['metadata'] = { globs: globStr };
      }

      const skillMd = `---\n${yaml.dump(fm).trimEnd()}\n---\n\n${(rule.parsed.body ?? '').trim()}\n`;
      writeFileSync(join(skillDir, 'SKILL.md'), skillMd, 'utf-8');
      skillNames.push(skillName);
      success(`Created skill: ${skillName}`);
    }

    const agentYaml = {
      spec_version: '0.1.0',
      name: agentName,
      version: '0.1.0',
      description: `Imported from Cursor project: ${dirName}`,
      ...(skillNames.length > 0 ? { skills: skillNames } : {}),
    };
    writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(agentYaml), 'utf-8');
    success('Created agent.yaml');

    return;
  }

  // --- Legacy fallback: .cursorrules or AGENTS.md ---
  let instructions = '';
  const cursorRulesPath = join(sourceDir, '.cursorrules');
  const agentsMdPath = join(sourceDir, 'AGENTS.md');

  if (existsSync(cursorRulesPath)) {
    instructions = readFileSync(cursorRulesPath, 'utf-8');
    info('Found .cursorrules (legacy)');
  } else if (existsSync(agentsMdPath)) {
    instructions = readFileSync(agentsMdPath, 'utf-8');
    info('Found AGENTS.md');
  } else {
    throw new Error('No .cursor/rules/ directory, .cursorrules, or AGENTS.md found in source directory');
  }

  const agentYaml = {
    spec_version: '0.1.0',
    name: agentName,
    version: '0.1.0',
    description: `Imported from Cursor project: ${dirName}`,
  };

  writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(agentYaml), 'utf-8');
  success('Created agent.yaml');

  writeFileSync(join(targetDir, 'SOUL.md'), `# Soul\n\n${instructions}`, 'utf-8');
  success('Created SOUL.md');

  writeFileSync(join(targetDir, 'AGENTS.md'), instructions, 'utf-8');
  success('Created AGENTS.md (preserved original)');
}

function importFromCrewAI(sourcePath: string, targetDir: string): void {
  // CrewAI uses YAML or Python for agent definitions
  const sourceFile = resolve(sourcePath);
  if (!existsSync(sourceFile)) {
    throw new Error(`Source file not found: ${sourceFile}`);
  }

  const content = readFileSync(sourceFile, 'utf-8');

  // Try to parse as YAML (CrewAI crew.yaml format)
  try {
    const crewConfig = yaml.load(content) as Record<string, unknown>;

    // Extract first agent definition
    const agents = crewConfig.agents as Record<string, { role?: string; goal?: string; backstory?: string }> | undefined;
    if (!agents) {
      throw new Error('No agents found in CrewAI config');
    }

    const [name, agentDef] = Object.entries(agents)[0];

    const agentYaml = {
      spec_version: '0.1.0',
      name: name.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
      version: '0.1.0',
      description: agentDef.goal || `Imported from CrewAI: ${name}`,
    };

    writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(agentYaml), 'utf-8');
    success('Created agent.yaml');

    let soulContent = '# Soul\n\n';
    if (agentDef.role) soulContent += `## Core Identity\n${agentDef.role}\n\n`;
    if (agentDef.backstory) soulContent += `## Background\n${agentDef.backstory}\n\n`;
    if (agentDef.goal) soulContent += `## Purpose\n${agentDef.goal}\n\n`;

    writeFileSync(join(targetDir, 'SOUL.md'), soulContent, 'utf-8');
    success('Created SOUL.md');

    // Import additional agents as sub-agents
    const agentEntries = Object.entries(agents);
    if (agentEntries.length > 1) {
      mkdirSync(join(targetDir, 'agents'), { recursive: true });
      for (const [subName, subDef] of agentEntries.slice(1)) {
        const subDir = join(targetDir, 'agents', subName);
        mkdirSync(subDir, { recursive: true });
        const subAgentYaml = {
          spec_version: '0.1.0',
          name: subName.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
          version: '0.1.0',
          description: subDef.goal || subName,
        };
        writeFileSync(join(subDir, 'agent.yaml'), yaml.dump(subAgentYaml), 'utf-8');

        let subSoul = '# Soul\n\n';
        if (subDef.role) subSoul += subDef.role + '\n';
        if (subDef.backstory) subSoul += '\n' + subDef.backstory + '\n';
        writeFileSync(join(subDir, 'SOUL.md'), subSoul, 'utf-8');

        success(`Imported sub-agent: ${subName}`);
      }
    }
  } catch (e) {
    throw new Error(`Failed to parse CrewAI config: ${(e as Error).message}`);
  }
}

function importFromCodex(sourcePath: string, targetDir: string): void {
  const sourceDir = resolve(sourcePath);

  // Codex CLI uses:
  //   AGENTS.md   — custom instructions (project root)
  //   codex.json  — model/provider config
  const agentsMdPath = join(sourceDir, 'AGENTS.md');
  const configPath = join(sourceDir, 'codex.json');

  let instructions = '';
  let config: Record<string, unknown> = {};

  if (existsSync(agentsMdPath)) {
    instructions = readFileSync(agentsMdPath, 'utf-8');
    info('Found AGENTS.md');
  } else {
    throw new Error('No AGENTS.md found in source directory');
  }

  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf-8'));
      info('Found codex.json');
    } catch { /* ignore malformed config */ }
  }

  const dirName = basename(sourceDir);

  // codex.json model format: "model-id" (no provider/ prefix, unlike opencode)
  const rawModel = (config.model as string) || undefined;
  const agentYaml: Record<string, unknown> = {
    spec_version: '0.1.0',
    name: dirName.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
    version: '0.1.0',
    description: `Imported from Codex CLI project: ${dirName}`,
  };
  if (rawModel) {
    agentYaml.model = { preferred: rawModel };
  }

  writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(agentYaml), 'utf-8');
  success('Created agent.yaml');

  // Convert AGENTS.md to SOUL.md (+ optional RULES.md)
  const sections = parseSections(instructions);
  let soulContent = '# Soul\n\n';
  let rulesContent = '# Rules\n\n';
  let hasRules = false;

  for (const [title, content] of sections) {
    const lower = title.toLowerCase();
    if (
      lower.includes('rule') ||
      lower.includes('constraint') ||
      lower.includes('never') ||
      lower.includes('always') ||
      lower.includes('must') ||
      lower.includes('compliance')
    ) {
      rulesContent += `## ${title}\n${content}\n\n`;
      hasRules = true;
    } else {
      soulContent += `## ${title}\n${content}\n\n`;
    }
  }

  if (sections.length === 0) {
    soulContent += instructions;
  }

  writeFileSync(join(targetDir, 'SOUL.md'), soulContent, 'utf-8');
  success('Created SOUL.md');

  if (hasRules) {
    writeFileSync(join(targetDir, 'RULES.md'), rulesContent, 'utf-8');
    success('Created RULES.md');
  }
}

function importFromOpenCode(sourcePath: string, targetDir: string): void {
  const sourceDir = resolve(sourcePath);

  // Look for AGENTS.md (OpenCode's instruction file) or opencode.json
  const agentsMdPath = join(sourceDir, 'AGENTS.md');
  const configPath = join(sourceDir, 'opencode.json');

  let instructions = '';
  let config: Record<string, unknown> = {};

  if (existsSync(agentsMdPath)) {
    instructions = readFileSync(agentsMdPath, 'utf-8');
    info('Found AGENTS.md');
  } else {
    throw new Error('No AGENTS.md found in source directory');
  }

  if (existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(configPath, 'utf-8'));
      info('Found opencode.json');
    } catch { /* ignore malformed config */ }
  }

  const dirName = basename(sourceDir);

  // Determine model from opencode.json (format: "provider/model-id")
  const rawModel = (config.model as string) || undefined;
  const model = rawModel?.includes('/') ? rawModel.split('/').slice(1).join('/') : rawModel;
  const agentYaml: Record<string, unknown> = {
    spec_version: '0.1.0',
    name: dirName.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
    version: '0.1.0',
    description: `Imported from OpenCode project: ${dirName}`,
  };
  if (model) {
    agentYaml.model = { preferred: model };
  }

  writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(agentYaml), 'utf-8');
  success('Created agent.yaml');

  // Convert instructions.md to SOUL.md + RULES.md
  const sections = parseSections(instructions);
  let soulContent = '# Soul\n\n';
  let rulesContent = '# Rules\n\n';
  let hasRules = false;

  for (const [title, content] of sections) {
    const lower = title.toLowerCase();
    if (lower.includes('rule') || lower.includes('constraint') || lower.includes('never') || lower.includes('always') || lower.includes('must') || lower.includes('compliance')) {
      rulesContent += `## ${title}\n${content}\n\n`;
      hasRules = true;
    } else {
      soulContent += `## ${title}\n${content}\n\n`;
    }
  }

  if (sections.length === 0) {
    soulContent += instructions;
  }

  writeFileSync(join(targetDir, 'SOUL.md'), soulContent, 'utf-8');
  success('Created SOUL.md');

  if (hasRules) {
    writeFileSync(join(targetDir, 'RULES.md'), rulesContent, 'utf-8');
    success('Created RULES.md');
  }
}

function importFromGemini(sourcePath: string, targetDir: string): void {
  const sourceDir = resolve(sourcePath);

  // Look for GEMINI.md
  const geminiMdPath = join(sourceDir, 'GEMINI.md');
  if (!existsSync(geminiMdPath)) {
    throw new Error('GEMINI.md not found in source directory');
  }

  const geminiMd = readFileSync(geminiMdPath, 'utf-8');

  // Look for .gemini/settings.json (optional)
  let settings: Record<string, unknown> = {};
  const settingsPath = join(sourceDir, '.gemini', 'settings.json');
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf-8'));
      info('Found .gemini/settings.json');
    } catch { /* ignore malformed config */ }
  }

  const dirName = basename(sourceDir);

  // Determine model from settings.json (can be string or { id, provider } object)
  const rawModel = settings.model;
  const model = typeof rawModel === 'object' && rawModel !== null
    ? (rawModel as Record<string, string>).id
    : rawModel as string | undefined;
  const agentYaml: Record<string, unknown> = {
    spec_version: '0.1.0',
    name: dirName.toLowerCase().replace(/[^a-z0-9-]/g, '-'),
    version: '0.1.0',
    description: `Imported from Gemini CLI project: ${dirName}`,
  };
  if (model) {
    agentYaml.model = { preferred: model };
  }

  // Ensure target directory exists
  mkdirSync(targetDir, { recursive: true });

  // Map approval mode to compliance
  if (settings.approvalMode) {
    const approvalMode = settings.approvalMode as string;
    let hitl: string | undefined;
    if (approvalMode === 'plan') hitl = 'always';
    else if (approvalMode === 'default') hitl = 'conditional';
    else if (approvalMode === 'yolo') hitl = 'none';
    else if (approvalMode === 'auto_edit') hitl = 'advisory';

    if (hitl) {
      agentYaml.compliance = {
        supervision: {
          human_in_the_loop: hitl,
        },
      };
    }
  }

  writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(agentYaml), 'utf-8');
  success('Created agent.yaml');

  // Convert GEMINI.md to SOUL.md + RULES.md
  const sections = parseSections(geminiMd);
  let soulContent = '# Soul\n\n';
  let rulesContent = '# Rules\n\n';
  let hasRules = false;

  for (const [title, content] of sections) {
    const lower = title.toLowerCase();
    if (lower.includes('rule') || lower.includes('constraint') || lower.includes('never') || lower.includes('always') || lower.includes('must') || lower.includes('compliance')) {
      rulesContent += `## ${title}\n${content}\n\n`;
      hasRules = true;
    } else {
      soulContent += `## ${title}\n${content}\n\n`;
    }
  }

  if (sections.length === 0) {
    soulContent += geminiMd;
  }

  writeFileSync(join(targetDir, 'SOUL.md'), soulContent, 'utf-8');
  success('Created SOUL.md');

  if (hasRules) {
    writeFileSync(join(targetDir, 'RULES.md'), rulesContent, 'utf-8');
    success('Created RULES.md');
  }
}

function parseSections(markdown: string): [string, string][] {
  const sections: [string, string][] = [];
  const lines = markdown.split('\n');
  let currentTitle = '';
  let currentContent = '';

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)/);
    if (headingMatch) {
      if (currentTitle) {
        sections.push([currentTitle, currentContent.trim()]);
      }
      currentTitle = headingMatch[1];
      currentContent = '';
    } else {
      currentContent += line + '\n';
    }
  }

  if (currentTitle) {
    sections.push([currentTitle, currentContent.trim()]);
  }

  return sections;
}

// ---------------------------------------------------------------------------
// Import from a Mistral Vibe workspace (.vibe) — IM-01..IM-08, MS-06
// ---------------------------------------------------------------------------

interface VibeSubagentImport {
  name: string;
  description: string;
  prompt: string;
  tools?: string[];
}

interface VibeImportPlan {
  agentsMd: string;
  name: string;
  description: string;
  model: string | undefined;
  skills: string[];
  subagents: VibeSubagentImport[];
  mcpServers: Record<string, unknown> | undefined;
}

/**
 * Import a Mistral Vibe workspace (.vibe directory + AGENTS.md) back into a
 * gitagent. All parsing and path validation happens BEFORE any write, so a
 * hostile or malformed workspace aborts the import without leaving a partial
 * agent.yaml behind (IM-07, MS-06).
 */
export function importFromVibe(sourcePath: string, targetDir: string): void {
  const sourceDir = resolve(sourcePath);
  const plan = readVibeSource(sourceDir); // parse + validate only
  writeVibeImport(plan, resolve(targetDir), sourceDir);
}

function readVibeSource(sourceDir: string): VibeImportPlan {
  const agentsMdPath = join(sourceDir, 'AGENTS.md');
  if (!existsSync(agentsMdPath)) {
    throw new Error(`No AGENTS.md found in source directory: ${sourceDir}`); // IM-07
  }
  const agentsMd = readFileSync(agentsMdPath, 'utf-8');
  const config = readVibeConfigToml(sourceDir);
  const mcpServers = readVibeMcpJson(sourceDir);
  const skills = readVibeSkillNames(sourceDir);
  const subagents = readVibeSubagents(sourceDir);
  return composeVibeImportPlan(sourceDir, agentsMd, config, {
    mcpServers,
    skills,
    subagents,
  });
}

function readVibeConfigToml(sourceDir: string): Record<string, unknown> {
  const configPath = join(sourceDir, '.vibe', 'config.toml');
  if (!existsSync(configPath)) return {};
  try {
    return parseToml(readFileSync(configPath, 'utf-8'));
  } catch (e) {
    throw new Error(`Failed to parse ${configPath}: ${(e as Error).message} — aborting vibe import`); // IM-07, MS-06
  }
}

function readVibeMcpJson(sourceDir: string): Record<string, unknown> | undefined {
  const mcpPath = join(sourceDir, '.vibe', 'mcp.json');
  if (!existsSync(mcpPath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(mcpPath, 'utf-8')) as { mcpServers?: Record<string, unknown> };
    return parsed.mcpServers ?? {};
  } catch (e) {
    throw new Error(`Failed to parse ${mcpPath}: ${(e as Error).message} — aborting vibe import`); // MS-06
  }
}

function readVibeSkillNames(sourceDir: string): string[] {
  const skillsDir = join(sourceDir, '.vibe', 'skills');
  if (!existsSync(skillsDir)) return [];
  const names: string[] = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!existsSync(join(skillsDir, entry.name, 'SKILL.md'))) continue;
    assertSafeVibeName(entry.name, 'skill'); // MS-06: path validation before mkdir
    names.push(entry.name);
  }
  return names;
}

function readVibeSubagents(sourceDir: string): VibeSubagentImport[] {
  const agentsDir = join(sourceDir, '.vibe', 'agents');
  if (!existsSync(agentsDir)) return [];
  const entries = readdirSync(agentsDir, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.toml'));
  return entries.map(entry => parseVibeSubagentFile(join(agentsDir, entry.name)));
}

function parseVibeSubagentFile(filePath: string): VibeSubagentImport {
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(readFileSync(filePath, 'utf-8'));
  } catch (e) {
    throw new Error(`Failed to parse ${filePath}: ${(e as Error).message} — aborting vibe import`); // MS-06
  }
  requireSubagentSchema(doc, filePath, 'schemaVersion', 1);
  requireSubagentSchema(doc, filePath, 'agentType', 'subagent');
  const rawName = readSubagentString(doc, 'name');
  if (!rawName) throw new Error(`${filePath}: subagent is missing "name" — aborting vibe import`);
  assertSafeVibeName(rawName, 'subagent'); // MS-06: reject "../escape" before mkdir
  return {
    name: normalizeGitagentName(rawName, `${filePath}: subagent name`),
    description: readSubagentString(doc, 'description') ?? rawName,
    prompt: readSubagentString(doc, 'prompt') ?? readSubagentString(doc, 'description') ?? '',
    tools: readSubagentTools(doc),
  };
}

function requireSubagentSchema(doc: Record<string, unknown>, filePath: string, key: string, expected: unknown): void {
  if (doc[key] !== expected) {
    throw new Error(`${filePath}: expected ${key} = ${JSON.stringify(expected)}, got ${JSON.stringify(doc[key])} — aborting vibe import`);
  }
}

function readSubagentString(doc: Record<string, unknown>, key: string): string | undefined {
  const value = doc[key];
  return typeof value === 'string' ? value : undefined;
}

function readSubagentTools(doc: Record<string, unknown>): string[] | undefined {
  const value = doc['tools'];
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function composeVibeImportPlan(
  sourceDir: string,
  agentsMd: string,
  config: Record<string, unknown>,
  parsed: {
    mcpServers: Record<string, unknown> | undefined;
    skills: string[];
    subagents: VibeSubagentImport[];
  },
): VibeImportPlan {
  const defaultAgent = typeof config['default_agent'] === 'string' ? config['default_agent'] : undefined;
  const rawName = defaultAgent ?? basename(sourceDir);
  const name = normalizeGitagentName(rawName, 'default_agent');
  const model = configModelToPreferred(config['model']); // IM-02; unknown fields ignored
  return {
    agentsMd,
    name,
    description: extractVibeDescription(agentsMd, name),
    model,
    skills: parsed.skills,
    subagents: parsed.subagents,
    mcpServers: parsed.mcpServers,
  };
}

function configModelToPreferred(model: unknown): string | undefined {
  if (typeof model === 'string') return model;
  if (typeof model === 'object' && model !== null) {
    const inner = (model as Record<string, unknown>)['model'];
    if (typeof inner === 'string') return inner;
  }
  return undefined;
}

/** Pull the one-line description from AGENTS.md's identity section when present. */
function extractVibeDescription(agentsMd: string, name: string): string {
  const sections = parseSections(agentsMd);
  if (sections.length === 0 || sections[0][0].trim() !== name) {
    return `Imported from Vibe workspace: ${name}`;
  }
  const firstLine = sections[0][1].split('\n').find(l => l.trim() !== '');
  if (!firstLine) return `Imported from Vibe workspace: ${name}`;
  return firstLine.trim();
}

/** Normalize a name to the gitagent spec pattern ^[a-z][a-z0-9-]*$ or fail loudly. */
function normalizeGitagentName(raw: string, kind: string): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  if (/^[a-z][a-z0-9-]*$/.test(slug)) return slug;
  throw new Error(`Invalid ${kind}: "${raw}" cannot be normalized to a valid gitagent agent name — aborting vibe import`);
}

function writeVibeImport(plan: VibeImportPlan, targetDir: string, sourceDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(join(targetDir, 'agent.yaml'), yaml.dump(buildVibeAgentYaml(plan)), 'utf-8');
  success('Created agent.yaml');
  writeVibeSoulAndRules(plan, targetDir);
  writeVibeSkills(plan, targetDir, sourceDir);
  writeVibeSubagentFiles(plan, targetDir);
}

function buildVibeAgentYaml(plan: VibeImportPlan): Record<string, unknown> {
  const agentYaml: Record<string, unknown> = {
    spec_version: '0.1.0',
    name: plan.name,
    version: '0.1.0',
    description: plan.description, // IM-05: loadable manifest
  };
  if (plan.model) agentYaml.model = { preferred: plan.model }; // IM-02
  if (plan.skills.length > 0) agentYaml.skills = plan.skills; // IM-03
  const agentsMap = buildVibeAgentsMap(plan.subagents); // IM-04
  if (agentsMap) agentYaml.agents = agentsMap;
  if (plan.mcpServers && Object.keys(plan.mcpServers).length > 0) {
    agentYaml.mcp_servers = plan.mcpServers; // IM-08 round trip
  }
  return agentYaml;
}

function buildVibeAgentsMap(subagents: VibeSubagentImport[]): Record<string, { description?: string }> | undefined {
  if (subagents.length === 0) return undefined;
  const map: Record<string, { description?: string }> = {};
  for (const sub of subagents) {
    map[sub.name] = sub.description ? { description: sub.description } : {};
  }
  return map;
}

function writeVibeSoulAndRules(plan: VibeImportPlan, targetDir: string): void {
  const sections = parseSections(plan.agentsMd);
  let soulContent = '# Soul\n\n';
  let rulesContent = '# Rules\n\n';
  let hasRules = false;
  for (const [title, content] of sections) {
    if (title.trim() === plan.name) continue; // identity section became agent.yaml
    if (isVibeRuleSection(title)) {
      rulesContent += `## ${title}\n${content}\n\n`;
      hasRules = true;
    } else {
      soulContent += `## ${title}\n${content}\n\n`;
    }
  }
  if (sections.length === 0) soulContent += plan.agentsMd; // IM-01: sectionless preserved verbatim
  writeFileSync(join(targetDir, 'SOUL.md'), soulContent, 'utf-8');
  success('Created SOUL.md');
  if (hasRules) {
    writeFileSync(join(targetDir, 'RULES.md'), rulesContent, 'utf-8');
    success('Created RULES.md');
  }
}

function isVibeRuleSection(title: string): boolean {
  const lower = title.toLowerCase();
  return lower.includes('rule') || lower.includes('constraint') || lower.includes('compliance') ||
    lower.includes('never') || lower.includes('always') || lower.includes('must');
}

function writeVibeSkills(plan: VibeImportPlan, targetDir: string, sourceDir: string): void {
  for (const skillName of plan.skills) {
    const sourceSkill = join(sourceDir, '.vibe', 'skills', skillName);
    const targetSkill = join(targetDir, 'skills', skillName);
    cpSync(sourceSkill, targetSkill, { recursive: true }); // IM-03: frontmatter survives unchanged
    success(`Imported skill: ${skillName}`);
  }
}

function writeVibeSubagentFiles(plan: VibeImportPlan, targetDir: string): void {
  if (plan.subagents.length === 0) return;
  mkdirSync(join(targetDir, 'agents'), { recursive: true });
  for (const sub of plan.subagents) {
    writeVibeSubagentFile(sub, join(targetDir, 'agents', sub.name));
    success(`Imported sub-agent: ${sub.name}`);
  }
}

function writeVibeSubagentFile(sub: VibeSubagentImport, subDir: string): void {
  mkdirSync(subDir, { recursive: true }); // OQ-7: agents/<name>/agent.yaml layout
  const subAgentYaml: Record<string, unknown> = {
    spec_version: '0.1.0',
    name: sub.name,
    version: '0.1.0',
    description: sub.description,
  };
  if (sub.tools && sub.tools.length > 0) subAgentYaml.tools = sub.tools;
  writeFileSync(join(subDir, 'agent.yaml'), yaml.dump(subAgentYaml), 'utf-8');
  writeFileSync(join(subDir, 'SOUL.md'), `# Soul\n\n${sub.prompt}\n`, 'utf-8');
}


export const importCommand = new Command('import')
  .description('Import from other agent formats')
  .requiredOption('--from <format>', 'Source format (claude, cursor, crewai, opencode, gemini, codex, vibe)')
  .argument('<path>', 'Source file or directory path')
  .option('-d, --dir <dir>', 'Target directory', '.')
  .action((sourcePath: string, options: ImportOptions) => {
    const targetDir = resolve(options.dir);

    heading('Importing agent');
    info(`Format: ${options.from}`);
    info(`Source: ${sourcePath}`);

    try {
      switch (options.from) {
        case 'claude':
          importFromClaude(sourcePath, targetDir);
          break;
        case 'cursor':
          importFromCursor(sourcePath, targetDir);
          break;
        case 'crewai':
          importFromCrewAI(sourcePath, targetDir);
          break;
        case 'opencode':
          importFromOpenCode(sourcePath, targetDir);
          break;
        case 'gemini':
          importFromGemini(sourcePath, targetDir);
          break;
        case 'codex':
          importFromCodex(sourcePath, targetDir);
          break;
        case 'vibe':
          importFromVibe(sourcePath, targetDir);
          break;
        default:
          error(`Unknown format: ${options.from}`);
          info('Supported formats: claude, cursor, crewai, opencode, gemini, codex, vibe');
          process.exit(1);
      }

      success('\nImport complete');
      info('Run `gitagent validate` to check the imported agent');
    } catch (e) {
      error((e as Error).message);
      process.exit(1);
    }
  });
