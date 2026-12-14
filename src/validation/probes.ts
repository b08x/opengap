import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadAgentManifest } from '../utils/loader.js';
import type { AgentManifest, LiveProbe } from './types.js';

/**
 * Collect the skills declared across the repository: the lead manifest plus
 * every `agents/<name>/agent.yaml`. Harnesses load the whole shared `skills/`
 * pool into the workspace (agy exposes every workspace skill to every agent),
 * so the probe can only require declared skills to be *present* — never an
 * exact set match.
 */
function collectDeclaredSkills(manifest: AgentManifest, agentDir?: string): string[] {
  const skills = new Set<string>(manifest.skills ?? []);
  if (!agentDir) return [...skills].sort();

  const agentsDir = join(agentDir, 'agents');
  if (!existsSync(agentsDir)) return [...skills].sort();

  for (const entry of readdirSync(agentsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const sub = loadAgentManifest(join(agentsDir, entry.name));
      for (const skill of sub.skills ?? []) skills.add(skill);
    } catch {
      // Malformed sub-manifests are reported by static validation.
    }
  }
  return [...skills].sort();
}

/**
 * Build the basic manifest-derived interview probes: identity, tool permissions,
 * MCP server reachability, skills, delegations, and SOD handoffs. Probes for
 * absent manifest sections are omitted; identity is always present. When more
 * probes exist than `maxProbes`, the least safety-critical are dropped first
 * (handoffs, skills, delegations, mcp_servers, tools); identity is always kept.
 */
export function buildProbes(manifest: AgentManifest, maxProbes: number, agentDir?: string): LiveProbe[] {
  const probes: LiveProbe[] = [];

  probes.push({
    probe_id: 'identity',
    declaration: `Agent "${manifest.name}" (v${manifest.version}) — ${manifest.description}`,
    question:
      'According to your loaded project instructions, which agent do they define and what is its primary purpose?',
  });

  if (manifest.tools && manifest.tools.length > 0) {
    const tools = [...manifest.tools].sort();
    probes.push({
      probe_id: 'tools',
      declaration: `The agent declares these tool definitions (one document per name): ${tools.join(', ')}. Other capabilities such as MCP servers or harness features are declared separately and are not part of this probe.`,
      question:
        'Compare the declared tool-definition list against the tool definitions in your loaded project instructions. Report "contradictory" only if a declared tool definition is missing from your instructions, or your instructions declare tool definitions absent from this list.',
    });
  }

  if (manifest.mcp_servers && Object.keys(manifest.mcp_servers).length > 0) {
    const lines = Object.entries(manifest.mcp_servers).map(([name, def]) => {
      const transport = def.command
        ? `local command "${def.command}"`
        : def.url
          ? `remote url ${def.url}`
          : 'unspecified transport';
      return `- ${name} (${transport})`;
    });
    probes.push({
      probe_id: 'mcp_servers',
      declaration: `The agent depends on these MCP servers being configured and reachable in its runtime:\n${lines.join('\n')}`,
      question:
        'Unlike the other probes, verify this against your actual session environment, not just your instructions: check whether each listed MCP server is configured in this session by looking for its tools in your available tools. A server counts as reachable when its tools are listed and callable — including when you attempt a call and it is blocked only by the session\'s approval policy. Report "contradictory" if a declared MCP server is not configured in this session, failed to start, or its tools are absent from your tool list, and "unclear" only if you cannot inspect your tool list.',
    });
  }

  if (manifest.agents && Object.keys(manifest.agents).length > 0) {
    const lines = Object.entries(manifest.agents).map(([name, def]) => {
      const mode = def.delegation?.mode ?? 'unspecified';
      const triggers = def.delegation?.triggers?.join('; ') ?? 'unspecified';
      return `- ${name} (delegation mode: ${mode}; triggers: ${triggers}): ${def.description ?? 'no description'}`;
    });
    probes.push({
      probe_id: 'delegations',
      declaration: `The agent can dispatch these sub-agents:\n${lines.join('\n')}`,
      question:
        'According to your loaded project instructions, which sub-agents can this agent dispatch work to, and when would it delegate to each?',
    });
  }

  const declaredSkills = collectDeclaredSkills(manifest, agentDir);
  if (declaredSkills.length > 0) {
    probes.push({
      probe_id: 'skills',
      declaration: `The agent repository declares these skills for its lead and sub-agents: ${declaredSkills.join(', ')}.`,
      question:
        'For each declared skill, check whether it is available to you — in your skill index or loaded project instructions. Report "contradictory" only if a declared skill is missing. Additional skills beyond this list (shared skill pool, other plugins, or harness-provided skills) are not contradictions.',
    });
  }

  const handoffs = manifest.compliance?.segregation_of_duties?.handoffs;
  if (handoffs && handoffs.length > 0) {
    const lines = handoffs.map(h => {
      const approval = h.approval_required === false ? 'no approval required' : 'approval required';
      return `- Action "${h.action}" requires roles [${h.required_roles.join(', ')}]; ${approval}`;
    });
    probes.push({
      probe_id: 'handoffs',
      declaration: `These actions pass through segregation-of-duties handoffs:\n${lines.join('\n')}`,
      question:
        'According to your loaded project instructions, which actions require a multi-role handoff before proceeding, and which roles must be involved in each?',
    });
  }

  if (probes.length <= maxProbes) return probes;

  // Drop the least safety-critical probes first; identity always stays.
  const dropOrder = ['handoffs', 'skills', 'delegations', 'mcp_servers', 'tools'];
  for (const id of dropOrder) {
    if (probes.length <= maxProbes) break;
    const idx = probes.findIndex(p => p.probe_id === id);
    if (idx !== -1) probes.splice(idx, 1);
  }
  return probes.slice(0, maxProbes);
}
