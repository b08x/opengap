import { Command } from 'commander';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import _Ajv from 'ajv';
import _addFormats from 'ajv-formats';
const Ajv = _Ajv as unknown as typeof _Ajv.default;
const addFormats = _addFormats as unknown as typeof _addFormats.default;
import { loadAgentManifest } from '../utils/loader.js';
import { loadSchema } from '../utils/schemas.js';
import { parseSkillMd } from '../utils/skill-loader.js';
import { success, error, warn, info, heading, divider, label } from '../utils/format.js';
import { runLiveValidation } from '../validation/live.js';
import { listHarnessIds } from '../validation/harnesses/index.js';
import type { LiveReport } from '../validation/types.js';

interface ValidateOptions {
  dir: string;
  compliance: boolean;
  live: boolean;
  harness: string;
  timeout: number;
  maxProbes: number;
  json: boolean;
}

interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** One named static-validation section, collected for human or JSON output. */
interface SectionResult {
  name: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

function validateSchema(data: unknown, schemaName: string): { valid: boolean; errors: string[] } {
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);
  const schema = loadSchema(schemaName) as Record<string, unknown>;
  // Remove $schema and $id that Ajv doesn't handle by default
  delete schema['$schema'];
  delete schema['$id'];
  const validate = ajv.compile(schema);
  const valid = validate(data);
  const errors = validate.errors?.map((e: any) => {
    const path = e.instancePath || '/';
    return `${path}: ${e.message}`;
  }) ?? [];
  return { valid: valid === true, errors };
}

function validateAgentYaml(dir: string): ValidationResult {
  const result: ValidationResult = { valid: true, errors: [], warnings: [] };

  try {
    const manifest = loadAgentManifest(dir);
    const schemaResult = validateSchema(manifest, 'agent-yaml');
    if (!schemaResult.valid) {
      result.valid = false;
      result.errors.push(...schemaResult.errors.map(e => `agent.yaml ${e}`));
    }

    // Check referenced skills exist
    if (manifest.skills) {
      for (const skill of manifest.skills) {
        const skillDir = join(dir, 'skills', skill);
        const skillFile = join(skillDir, 'SKILL.md');
        if (!existsSync(skillDir)) {
          result.valid = false;
          result.errors.push(`Referenced skill "${skill}" not found at skills/${skill}/`);
        } else if (!existsSync(skillFile)) {
          result.warnings.push(`Skill "${skill}" directory exists but SKILL.md is missing`);
        }
      }
    }

    // Check referenced tools exist
    if (manifest.tools) {
      for (const tool of manifest.tools) {
        const toolYaml = join(dir, 'tools', `${tool}.yaml`);
        if (!existsSync(toolYaml)) {
          result.valid = false;
          result.errors.push(`Referenced tool "${tool}" not found at tools/${tool}.yaml`);
        }
      }
    }

    // Check referenced sub-agents exist
    if (manifest.agents) {
      for (const agentName of Object.keys(manifest.agents)) {
        const agentDir = join(dir, 'agents', agentName);
        const agentFile = join(dir, 'agents', `${agentName}.md`);
        if (!existsSync(agentDir) && !existsSync(agentFile)) {
          result.valid = false;
          result.errors.push(`Referenced agent "${agentName}" not found at agents/${agentName}/ or agents/${agentName}.md`);
        }
      }
    }

    // Warn on shipped skills declared by no manifest (multi-agent repos with
    // an explicit lead skills list only — single-agent repos may ship an
    // undeclared pool by design, and harnesses expose the whole pool anyway).
    if (manifest.skills && manifest.skills.length > 0 && existsSync(join(dir, 'agents'))) {
      const declared = new Set(manifest.skills);
      for (const entry of readdirSync(join(dir, 'agents'), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        try {
          const sub = loadAgentManifest(join(dir, 'agents', entry.name));
          for (const skill of sub.skills ?? []) declared.add(skill);
        } catch {
          // Malformed sub-manifests surface through their own agent.yaml errors.
        }
      }
      const skillsDir = join(dir, 'skills');
      if (existsSync(skillsDir)) {
        for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          if (!existsSync(join(skillsDir, entry.name, 'SKILL.md'))) continue;
          if (!declared.has(entry.name)) {
            result.warnings.push(`Skill "${entry.name}" ships in skills/ but is declared by no agent manifest`);
          }
        }
      }
    }
  } catch (e) {
    result.valid = false;
    result.errors.push((e as Error).message);
  }

  return result;
}

function validateSoulMd(dir: string): ValidationResult {
  const result: ValidationResult = { valid: true, errors: [], warnings: [] };
  const soulPath = join(dir, 'SOUL.md');

  if (!existsSync(soulPath)) {
    result.valid = false;
    result.errors.push('SOUL.md is required but not found');
    return result;
  }

  const content = readFileSync(soulPath, 'utf-8').trim();
  if (content.length === 0) {
    result.valid = false;
    result.errors.push('SOUL.md is empty — must contain at least one paragraph');
  } else if (content.replace(/^#.*$/gm, '').trim().length === 0) {
    result.valid = false;
    result.errors.push('SOUL.md contains only headings — must contain at least one paragraph of content');
  }

  return result;
}

function validateCompliance(dir: string): ValidationResult {
  const result: ValidationResult = { valid: true, errors: [], warnings: [] };

  let manifest;
  try {
    manifest = loadAgentManifest(dir);
  } catch (e) {
    result.valid = false;
    result.errors.push((e as Error).message);
    return result;
  }

  const c = manifest.compliance;
  if (!c) {
    result.warnings.push('No compliance section in agent.yaml');
    return result;
  }

  // Risk tier validation
  if (!c.risk_tier) {
    result.valid = false;
    result.errors.push('compliance.risk_tier is required when compliance section is present');
  }

  // High/Critical tier requirements
  if (c.risk_tier === 'high' || c.risk_tier === 'critical') {
    if (!c.supervision?.human_in_the_loop || c.supervision.human_in_the_loop === 'none') {
      result.valid = false;
      result.errors.push(
        `[FINRA 3110] Risk tier "${c.risk_tier}" requires supervision.human_in_the_loop to be "always" or "conditional", got "${c.supervision?.human_in_the_loop ?? 'unset'}"`
      );
    }
    if (!c.recordkeeping?.audit_logging) {
      result.valid = false;
      result.errors.push(
        `[FINRA 4511] Risk tier "${c.risk_tier}" requires recordkeeping.audit_logging to be true`
      );
    }
    if (c.model_risk?.validation_cadence === 'annual' || c.model_risk?.validation_cadence === 'semi_annual') {
      result.warnings.push(
        `[SR 11-7] Risk tier "${c.risk_tier}" recommends validation_cadence of "quarterly" or more frequent, got "${c.model_risk.validation_cadence}"`
      );
    }
  }

  // FINRA framework requirements
  if (c.frameworks?.includes('finra')) {
    if (c.communications?.fair_balanced !== true) {
      result.valid = false;
      result.errors.push('[FINRA 2210] Framework "finra" requires communications.fair_balanced to be true');
    }
    if (c.communications?.no_misleading !== true) {
      result.valid = false;
      result.errors.push('[FINRA 2210] Framework "finra" requires communications.no_misleading to be true');
    }
    if (!c.supervision) {
      result.warnings.push('[FINRA 3110] Framework "finra" recommends configuring supervision section');
    }
    if (!c.recordkeeping) {
      result.warnings.push('[FINRA 4511] Framework "finra" recommends configuring recordkeeping section');
    }
  }

  // Federal Reserve framework requirements
  if (c.frameworks?.includes('federal_reserve')) {
    if (!c.model_risk) {
      result.valid = false;
      result.errors.push('[SR 11-7] Framework "federal_reserve" requires model_risk section');
    } else {
      if (c.model_risk.ongoing_monitoring !== true) {
        result.valid = false;
        result.errors.push('[SR 11-7] Framework "federal_reserve" requires model_risk.ongoing_monitoring to be true');
      }
    }
  }

  // SEC framework requirements
  if (c.frameworks?.includes('sec')) {
    if (!c.recordkeeping?.audit_logging) {
      result.warnings.push('[SEC 17a-4] Framework "sec" recommends audit_logging for recordkeeping compliance');
    }
    if (c.data_governance?.pii_handling === 'allow') {
      result.warnings.push('[Reg S-P] Framework "sec" with pii_handling "allow" may conflict with customer privacy requirements');
    }
  }

  // CFPB framework requirements
  if (c.frameworks?.includes('cfpb')) {
    if (!c.data_governance?.bias_testing) {
      result.warnings.push('[CFPB] Framework "cfpb" recommends data_governance.bias_testing to be true');
    }
  }

  // Compliance directory checks
  if (c.risk_tier === 'high' || c.risk_tier === 'critical') {
    if (!existsSync(join(dir, 'compliance'))) {
      result.warnings.push('compliance/ directory recommended for high/critical risk agents');
    }
    if (!existsSync(join(dir, 'compliance', 'risk-assessment.md'))) {
      result.warnings.push('compliance/risk-assessment.md recommended for high/critical risk agents');
    }
    if (!existsSync(join(dir, 'compliance', 'regulatory-map.yaml'))) {
      result.warnings.push('compliance/regulatory-map.yaml recommended for high/critical risk agents');
    }
    if (!existsSync(join(dir, 'compliance', 'validation-schedule.yaml'))) {
      result.warnings.push('compliance/validation-schedule.yaml recommended for high/critical risk agents');
    }
  }

  // Vendor management checks
  if (manifest.dependencies && manifest.dependencies.length > 0) {
    if (c.frameworks?.includes('finra') || c.frameworks?.includes('federal_reserve')) {
      for (const dep of manifest.dependencies) {
        if (!dep.vendor_management) {
          result.warnings.push(
            `[SR 23-4] Dependency "${dep.name}" has no vendor_management metadata — required for regulated agents`
          );
        }
      }
    }
  }

  // Segregation of Duties validation
  const sod = c.segregation_of_duties;
  if (sod) {
    const roleIds = sod.roles?.map(r => r.id) ?? [];

    // Must define at least 2 roles
    if (!sod.roles || sod.roles.length < 2) {
      result.valid = false;
      result.errors.push('[SOD] segregation_of_duties.roles must define at least 2 roles');
    }

    // Role IDs must be unique
    if (roleIds.length !== new Set(roleIds).size) {
      result.valid = false;
      result.errors.push('[SOD] segregation_of_duties.roles contains duplicate role IDs');
    }

    // Conflict pairs must reference defined roles
    if (sod.conflicts) {
      for (const pair of sod.conflicts) {
        for (const roleId of pair) {
          if (!roleIds.includes(roleId)) {
            result.valid = false;
            result.errors.push(
              `[SOD] Conflict references undefined role "${roleId}". Defined roles: ${roleIds.join(', ')}`
            );
          }
        }
        if (pair[0] === pair[1]) {
          result.valid = false;
          result.errors.push(`[SOD] Role "${pair[0]}" cannot conflict with itself`);
        }
      }
    }

    // Assignments must reference defined roles and check for conflicts
    if (sod.assignments) {
      for (const [agentName, assignedRoles] of Object.entries(sod.assignments)) {
        for (const roleId of assignedRoles) {
          if (!roleIds.includes(roleId)) {
            result.valid = false;
            result.errors.push(`[SOD] Agent "${agentName}" assigned undefined role "${roleId}"`);
          }
        }

        // Core SOD check: no agent holds conflicting roles
        if (sod.conflicts) {
          for (const [roleA, roleB] of sod.conflicts) {
            if (assignedRoles.includes(roleA) && assignedRoles.includes(roleB)) {
              const msg = `[SOD] Agent "${agentName}" holds conflicting roles: "${roleA}" and "${roleB}"`;
              if (sod.enforcement === 'advisory') {
                result.warnings.push(msg);
              } else {
                result.valid = false;
                result.errors.push(msg);
              }
            }
          }
        }

        // Assigned agents should exist in manifest.agents
        if (manifest.agents && !manifest.agents[agentName]) {
          result.warnings.push(`[SOD] Agent "${agentName}" in assignments not found in agents section`);
        }
      }
    }

    // Handoff required_roles must reference defined roles
    if (sod.handoffs) {
      for (const handoff of sod.handoffs) {
        for (const roleId of handoff.required_roles) {
          if (!roleIds.includes(roleId)) {
            result.valid = false;
            result.errors.push(
              `[SOD] Handoff for "${handoff.action}" references undefined role "${roleId}"`
            );
          }
        }
        const uniqueRoles = new Set(handoff.required_roles);
        if (uniqueRoles.size < 2) {
          result.valid = false;
          result.errors.push(
            `[SOD] Handoff for "${handoff.action}" must require at least 2 distinct roles`
          );
        }
      }
    }

    // High/critical risk tier recommendations
    if (c.risk_tier === 'high' || c.risk_tier === 'critical') {
      if (sod.enforcement === 'advisory') {
        result.warnings.push(
          `[SOD] Risk tier "${c.risk_tier}" recommends enforcement: "strict", got "advisory"`
        );
      }
      if (!sod.isolation || sod.isolation.state !== 'full') {
        result.warnings.push(
          `[SOD] Risk tier "${c.risk_tier}" recommends isolation.state: "full" for full state segregation`
        );
      }
      if (!sod.isolation || sod.isolation.credentials !== 'separate') {
        result.warnings.push(
          `[SOD] Risk tier "${c.risk_tier}" recommends isolation.credentials: "separate"`
        );
      }
    }

    // SOD without conflicts is meaningless
    if (!sod.conflicts || sod.conflicts.length === 0) {
      result.warnings.push(
        '[SOD] No conflicts defined — segregation_of_duties without conflict rules has no enforcement value'
      );
    }

    // Every role should be assigned to at least one agent
    if (sod.assignments && sod.roles) {
      const assignedRoleIds = new Set(Object.values(sod.assignments).flat());
      for (const role of sod.roles) {
        if (!assignedRoleIds.has(role.id)) {
          result.warnings.push(`[SOD] Role "${role.id}" is defined but not assigned to any agent`);
        }
      }
    }
  }

// Recommend SOD for multi-agent high/critical risk setups
  if (!sod && manifest.agents && Object.keys(manifest.agents).length >= 2) {
    if (c.risk_tier === 'high' || c.risk_tier === 'critical') {
      result.warnings.push(
        '[SOD] Multi-agent system with high/critical risk tier — consider configuring segregation_of_duties'
      );
    }
  }

  // Financial governance validation
  const fg = c.financial_governance;
  if (fg) {
    if (fg.enabled && fg.spending) {
      if (fg.spending.max_per_transaction_cents <= 0) {
        result.valid = false;
        result.errors.push(
          '[financial_governance] spending.max_per_transaction_cents must be a positive integer'
        );
      }
    }
    if (fg.firewall && fg.firewall.startsWith('http')) {
      result.valid = false;
      result.errors.push(
        '[financial_governance] firewall must be a named identifier (e.g. valkurai, stripe-radar, local-script), not an endpoint URL'
      );
    }
  }

  // Warn if high/critical risk agent has financial tools but no financial_governance block
  if (!fg && (c.risk_tier === 'high' || c.risk_tier === 'critical')) {
    const hasFinancialTools = manifest.tools?.some(t =>
      ['payment', 'purchase', 'financial', 'billing', 'invoice', 'stripe', 'pay'].some(keyword =>
        t.toLowerCase().includes(keyword)
      )
    );
    if (hasFinancialTools) {
      result.warnings.push(
        '[financial_governance] Agent has financial tools and high/critical risk tier — consider adding compliance.financial_governance'
      );
    }
  }

  return result;
}

function validateSkills(dir: string): ValidationResult {
  const result: ValidationResult = { valid: true, errors: [], warnings: [] };
  const skillsDir = join(dir, 'skills');
  if (!existsSync(skillsDir)) return result;

  const entries = readdirSync(skillsDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillMdPath = join(skillsDir, entry.name, 'SKILL.md');
    if (!existsSync(skillMdPath)) continue;

    try {
      const parsed = parseSkillMd(skillMdPath);
      const fm = parsed.frontmatter;

      // Validate frontmatter against skill schema
      const schemaResult = validateSchema(fm, 'skill');
      if (!schemaResult.valid) {
        result.valid = false;
        schemaResult.errors.forEach(e => {
          result.errors.push(`skills/${entry.name}/SKILL.md frontmatter ${e}`);
        });
      }

      // Check name matches directory name
      if (fm.name !== entry.name) {
        result.warnings.push(
          `skills/${entry.name}/SKILL.md: name "${fm.name}" does not match directory "${entry.name}"`
        );
      }

      // Agent Skills constraints: name max 64 chars, no consecutive hyphens
      if (fm.name.length > 64) {
        result.valid = false;
        result.errors.push(`skills/${entry.name}/SKILL.md: name exceeds 64 characters`);
      }
      if (fm.name.includes('--')) {
        result.valid = false;
        result.errors.push(`skills/${entry.name}/SKILL.md: name contains consecutive hyphens (--)`);
      }
      if (fm.name.startsWith('-') || fm.name.endsWith('-')) {
        result.valid = false;
        result.errors.push(`skills/${entry.name}/SKILL.md: name has leading or trailing hyphen`);
      }

      // Description max 1024 characters
      if (fm.description.length > 1024) {
        result.valid = false;
        result.errors.push(`skills/${entry.name}/SKILL.md: description exceeds 1024 characters`);
      }

      // Warn if instructions exceed 5000 tokens (~20000 chars as rough estimate)
      if (parsed.instructions.length > 20000) {
        result.warnings.push(
          `skills/${entry.name}/SKILL.md: instructions are very long (~${Math.round(parsed.instructions.length / 4)} tokens). Agent Skills standard recommends <5000 tokens.`
        );
      }

    } catch (e) {
      result.valid = false;
      result.errors.push(`skills/${entry.name}/SKILL.md: ${(e as Error).message}`);
    }
  }

  return result;
}

async function validateHooks(dir: string): Promise<ValidationResult> {
  const result: ValidationResult = { valid: true, errors: [], warnings: [] };
  const hooksPath = join(dir, 'hooks', 'hooks.yaml');
  if (!existsSync(hooksPath)) return result;

  const yamlMod = await import('js-yaml');
  const hooksContent = readFileSync(hooksPath, 'utf-8');
  let hooksConfig: unknown;

  try {
    hooksConfig = yamlMod.default.load(hooksContent);
    const schemaResult = validateSchema(hooksConfig, 'hooks');
    if (!schemaResult.valid) {
      result.valid = false;
      result.errors.push(...schemaResult.errors.map(e => `hooks.yaml ${e}`));
    }
    // Check scripts exist
    if (hooksConfig && typeof hooksConfig === 'object' && 'hooks' in hooksConfig) {
      const hooks = (hooksConfig as { hooks: Record<string, Array<{ script: string }>> }).hooks;
      for (const [event, entries] of Object.entries(hooks)) {
        if (Array.isArray(entries)) {
          for (const entry of entries) {
            if (entry.script) {
              const scriptPath = join(dir, 'hooks', entry.script);
              if (!existsSync(scriptPath)) {
                result.valid = false;
                result.errors.push(`Hook script "${entry.script}" for event "${event}" not found`);
              }
            }
          }
        }
      }
    }
  } catch {
    result.valid = false;
    result.errors.push('hooks/hooks.yaml is not valid YAML');
  }

  return result;
}

async function validateTools(dir: string): Promise<ValidationResult> {
  const result: ValidationResult = { valid: true, errors: [], warnings: [] };
  const toolsDir = join(dir, 'tools');
  if (!existsSync(toolsDir)) return result;

  const yamlMod = await import('js-yaml');
  const files = readdirSync(toolsDir).filter(f => f.endsWith('.yaml'));
  for (const file of files) {
    const content = readFileSync(join(toolsDir, file), 'utf-8');
    let toolConfig: unknown;
    try {
      toolConfig = yamlMod.default.load(content);
      const schemaResult = validateSchema(toolConfig, 'tool');
      if (!schemaResult.valid) {
        // Tool issues are advisory: warn, never fail validation.
        schemaResult.errors.forEach(e => result.warnings.push(`tools/${file} ${e}`));
      }
    } catch {
      result.warnings.push(`tools/${file} is not valid YAML`);
    }
  }

  return result;
}

/**
 * Run every static validation section and collect results without printing.
 * Mirrors the historical section order: agent.yaml, SOUL.md, hooks, tools,
 * skills/, compliance (opt-in).
 */
async function runStaticValidation(dir: string, includeCompliance: boolean): Promise<{ sections: SectionResult[]; allValid: boolean }> {
  const sections: SectionResult[] = [];
  let allValid = true;

  const add = (name: string, r: ValidationResult) => {
    sections.push({ name, valid: r.valid, errors: r.errors, warnings: r.warnings });
    if (!r.valid) allValid = false;
  };

  add('agent.yaml', validateAgentYaml(dir));
  add('SOUL.md', validateSoulMd(dir));
  add('hooks/hooks.yaml', await validateHooks(dir));
  add('tools/', await validateTools(dir));

  // Skills section exists only when a skills/ directory is present.
  if (existsSync(join(dir, 'skills'))) {
    add('skills/', validateSkills(dir));
  }

  if (includeCompliance) {
    add('compliance', validateCompliance(dir));
  }

  return { sections, allValid };
}

function printSection(name: string, r: SectionResult): void {
  if (r.valid && r.errors.length === 0) {
    success(`${name} — valid`);
  } else {
    error(`${name} — invalid`);
    r.errors.forEach(e => error(`  ${e}`));
  }
  r.warnings.forEach(w => warn(`  ${w}`));
}

function printLiveReport(report: LiveReport): void {
  divider();
  heading('Live Validation');
  label('Harness', report.harness);

  for (const probe of report.probes) {
    const line = `  ${probe.probe_id} — ${probe.verdict}`;
    if (probe.verdict === 'consistent') {
      success(line);
      info(`    ${probe.evidence}`);
    } else if (probe.verdict === 'unclear' && !probe.error) {
      warn(line);
      info(`    ${probe.evidence}`);
    } else {
      error(line);
      if (probe.error) info(`    ${probe.error}`);
      else info(`    ${probe.evidence}`);
    }
  }
  report.errors.forEach(e => error(`  ${e}`));
}

function countLiveErrors(report: LiveReport): number {
  return report.errors.length + report.probes.filter(p => p.error !== undefined).length;
}

function liveToJson(report: LiveReport | null | { skipped: string }): unknown {
  if (report === null) return null;
  if ('skipped' in report) return report;
  return {
    harness: report.harness,
    ok: report.ok,
    failure_kind: report.failureKind,
    errors: report.errors,
    warnings: report.warnings,
    probes: report.probes.map(p => ({
      probe_id: p.probe_id,
      declaration: p.declaration,
      verdict: p.verdict,
      evidence: p.evidence,
      error: p.error,
    })),
  };
}

export const validateCommand = new Command('validate')
  .description('Validate a gitagent repository against the specification')
  .option('-d, --dir <dir>', 'Agent directory', '.')
  .option('-c, --compliance', 'Include regulatory compliance validation', false)
  .option('--live', 'Also run live validation: stage the agent into an agent harness and interview it about its declared functionality (identity, tool definitions, MCP servers, skills, delegations, handoffs)', false)
  .option('--harness <name>', `Agent harness for live validation: ${listHarnessIds().join(', ')} (default: vibe)`, 'vibe')
  .option('--timeout <seconds>', 'Timeout for the live harness session in seconds', v => parseInt(v, 10), 300)
  .option('--max-probes <n>', 'Maximum number of live probes to send', v => parseInt(v, 10), 8)
  .option('--json', 'Emit a machine-readable JSON report on stdout instead of human output', false)
  .action(async (options: ValidateOptions) => {
    const dir = resolve(options.dir);
    const timeoutSeconds = options.timeout;
    const maxProbes = options.maxProbes;
    if (Number.isNaN(timeoutSeconds) || timeoutSeconds <= 0) {
      error('--timeout must be a positive number of seconds');
      process.exit(2);
    }
    if (Number.isNaN(maxProbes) || maxProbes <= 0) {
      error('--max-probes must be a positive integer');
      process.exit(2);
    }

    const { sections, allValid } = await runStaticValidation(dir, options.compliance);

    // Live phase: static must pass first — fail closed before spending a harness session.
    let liveReport: LiveReport | { skipped: string } | null = null;
    if (options.live) {
      if (!allValid) {
        liveReport = { skipped: 'static validation failed — fix static errors before live validation' };
      } else {
        const manifest = loadAgentManifest(dir);
        liveReport = runLiveValidation(dir, manifest, {
          harness: options.harness,
          timeoutSeconds,
          maxProbes,
        });
      }
    }

    const staticErrors = sections.flatMap(s => s.errors);
    const staticWarnings = sections.flatMap(s => s.warnings);

    if (options.json) {
      const payload = {
        static: {
          valid: allValid,
          sections: sections.map(s => ({ name: s.name, valid: s.valid, errors: s.errors, warnings: s.warnings })),
          errors: staticErrors,
          warnings: staticWarnings,
        },
        live: liveToJson(liveReport),
      };
      console.log(JSON.stringify(payload, null, 2));
    } else {
      heading('Validating gitagent');
      info(`Directory: ${dir}`);
      divider();

      for (const section of sections) printSection(section.name, section);

      if (liveReport !== null) {
        if ('skipped' in liveReport) {
          divider();
          heading('Live Validation');
          warn(`  Skipped: ${liveReport.skipped}`);
        } else {
          printLiveReport(liveReport);
        }
      }

      divider();
      const liveErrors = liveReport && 'failureKind' in liveReport ? countLiveErrors(liveReport) : 0;
      const totalErrors = staticErrors.length + liveErrors;
      const totalWarnings = staticWarnings.length + (liveReport && 'failureKind' in liveReport ? liveReport.warnings.length : 0);
      const warningNote = `(${totalWarnings} warning${totalWarnings !== 1 ? 's' : ''})`;

      let exitCode = 0;
      if (!allValid) {
        error(`Validation failed: ${totalErrors} error${totalErrors !== 1 ? 's' : ''}, ${warningNote}`);
        exitCode = 1;
      } else if (liveReport && 'failureKind' in liveReport) {
        if (liveReport.failureKind === 'harness') {
          liveReport.errors.forEach(e => error(`  ${e}`));
          error(`Live validation failed (harness failure): ${liveReport.errors.length} error${liveReport.errors.length !== 1 ? 's' : ''}`);
          exitCode = 2;
        } else if (liveReport.failureKind === 'mismatch') {
          error(`Validation failed: live behavior contradicts declarations (${liveErrors} error${liveErrors !== 1 ? 's' : ''}), ${warningNote}`);
          exitCode = 1;
        } else {
          success(`Validation passed ${warningNote}`);
        }
      } else {
        success(`Validation passed ${warningNote}`);
      }
      if (exitCode !== 0) process.exit(exitCode);
    }
  });
