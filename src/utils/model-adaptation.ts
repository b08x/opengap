import { join, resolve } from 'node:path';
import { loadAgentManifest, loadYamlIfExists, type AgentManifest } from './loader.js';
import {
  inferModelTier,
  type CheckedSources,
  type DiscoveredModel,
  type DiscoveryResult,
  type ProviderSourceType,
  type ReasoningLevel,
} from './model-discovery.js';

export interface AgentModelTarget {
  key: string;
  name: string;
  role: 'lead' | 'sub-agent';
  configuredModel?: string;
}

export interface ResolvedModelSelection {
  model: string;
  providerId?: string;
  apiBase?: string;
  apiKeyEnvVar?: string;
  openaiCompatible?: boolean;
  reasoningLevel?: ReasoningLevel;
  source?: 'explicit' | 'original' | 'adapted';
}

export interface ExportModelOverrides {
  lead?: ResolvedModelSelection;
  agents?: Record<string, ResolvedModelSelection>;
}

export interface WizardContext {
  format: string;
  targets: AgentModelTarget[];
  discovery: DiscoveryResult;
  suggested: ExportModelOverrides;
}

export type WizardRunner = (context: WizardContext) => Promise<ExportModelOverrides>;

export interface ResolveModelsOptions {
  format: string;
  targets: AgentModelTarget[];
  discovery: DiscoveryResult;
  explicitModel?: string;
  wizard?: boolean;
  noInteractive?: boolean;
  isTTY?: boolean;
  runWizard?: WizardRunner;
}

export class ModelDiscoveryError extends Error {
  readonly format: string;
  readonly checkedSources: CheckedSources;

  constructor(format: string, checkedSources: CheckedSources) {
    const lines: string[] = [
      `No available model providers or models discovered for format "${format}".`,
      '',
      'Checked target config paths:',
      ...(checkedSources.configPaths.length > 0
        ? checkedSources.configPaths.map(p => `  - ${p}`)
        : ['  - (none for this format)']),
      '',
      'Checked environment variables:',
      `  - ${checkedSources.envVars.join(', ')}`,
      '',
      'Checked local endpoints:',
      ...(checkedSources.localEndpoints.length > 0
        ? checkedSources.localEndpoints.map(e => `  - ${e}`)
        : ['  - (none)']),
      '',
      'To resolve: set a provider API key (e.g. OPENAI_API_KEY, ANTHROPIC_API_KEY, OPENROUTER_API_KEY),',
      'configure the target harness, start a local runtime (e.g. Ollama), or pass --model <id>.',
    ];
    super(lines.join('\n'));
    this.name = 'ModelDiscoveryError';
    this.format = format;
    this.checkedSources = checkedSources;
  }
}

/**
 * Extract lead and sub-agent model targets from an agent directory (read-only).
 */
export function extractAgentModelTargets(dir: string): AgentModelTarget[] {
  const agentDir = resolve(dir);
  const manifest = loadAgentManifest(agentDir);
  const targets: AgentModelTarget[] = [
    {
      key: 'lead',
      name: manifest.name,
      role: 'lead',
      configuredModel: manifest.model?.preferred,
    },
  ];

  if (manifest.agents) {
    for (const [subKey, subConfig] of Object.entries(manifest.agents)) {
      const subManifest = loadYamlIfExists<AgentManifest>(join(agentDir, 'agents', subKey, 'agent.yaml'));
      targets.push({
        key: subKey,
        name: subManifest?.name ?? subKey,
        role: 'sub-agent',
        configuredModel: subManifest?.model?.preferred ?? (subConfig as { model?: string } | undefined)?.model,
      });
    }
  }

  return targets;
}

/**
 * Find a discovered model matching a configured model ID.
 */
export function findMatchingModel(configuredModel: string | undefined, models: DiscoveredModel[]): DiscoveredModel | undefined {
  if (!configuredModel || !configuredModel.trim()) return undefined;
  const target = configuredModel.trim();
  const targetLower = target.toLowerCase();
  const targetBare = targetLower.includes('/') ? targetLower.split('/').slice(1).join('/') : targetLower;

  // 1. Exact match
  const exact = models.find(m => m.id === target);
  if (exact) return exact;

  // 2. Case-insensitive match
  const ci = models.find(m => m.id.toLowerCase() === targetLower);
  if (ci) return ci;

  // 3. Bare model name match (e.g. claude-sonnet-4 matches anthropic/claude-sonnet-4)
  return models.find(m => {
    const mLower = m.id.toLowerCase();
    const mBare = mLower.includes('/') ? mLower.split('/').slice(1).join('/') : mLower;
    return mBare === targetBare;
  });
}

function sourceWeight(source: ProviderSourceType): number {
  switch (source) {
    case 'target-config':
      return 100;
    case 'env':
      return 50;
    case 'local':
      return 10;
  }
}

function formatAffinityWeight(format: string, model: DiscoveredModel): number {
  const p = model.providerId.toLowerCase();
  switch (format) {
    case 'claude-code':
      return p === 'anthropic' ? 30 : 0;
    case 'gemini':
    case 'antigravity':
      return p === 'google' ? 30 : 0;
    case 'codex':
    case 'openai':
      return p === 'openai' ? 30 : model.openaiCompatible ? 15 : 0;
    case 'vibe':
      return p === 'mistral' ? 25 : model.openaiCompatible ? 20 : 0;
    case 'github':
    case 'copilot':
      return p === 'github' ? 30 : p === 'openai' ? 20 : 0;
    default:
      return 0;
  }
}

function inferModelFamily(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('gpt') || /\bo[134]\b/.test(lower) || lower.startsWith('o1') || lower.startsWith('o3') || lower.startsWith('o4')) return 'openai';
  if (lower.includes('gemini')) return 'gemini';
  if (lower.includes('mistral') || lower.includes('codestral') || lower.includes('devstral')) return 'mistral';
  if (lower.includes('deepseek')) return 'deepseek';
  if (lower.includes('llama')) return 'llama';
  if (lower.includes('qwen')) return 'qwen';
  if (lower.includes('grok')) return 'grok';
  return 'other';
}

function selectBestMatch(
  configuredModel: string | undefined,
  models: DiscoveredModel[],
  format: string,
): DiscoveredModel {
  const desiredTier = configuredModel ? inferModelTier(configuredModel) : 'balanced';
  const desiredFamily = configuredModel ? inferModelFamily(configuredModel) : 'other';

  const scored = models.map(m => {
    let score = sourceWeight(m.source) + formatAffinityWeight(format, m);
    const tier = m.tier ?? inferModelTier(m.id, m.capabilities);
    if (tier === desiredTier) score += 20;
    if (desiredFamily !== 'other' && inferModelFamily(m.id) === desiredFamily) score += 15;
    score += Math.min((m.valueScore ?? 0) * 0.1, 10);
    return { model: m, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.model.id.localeCompare(b.model.id);
  });

  return scored[0]!.model;
}

function toSelection(model: DiscoveredModel, source: 'explicit' | 'original' | 'adapted'): ResolvedModelSelection {
  return {
    model: model.id,
    providerId: model.providerId,
    apiBase: model.apiBase,
    apiKeyEnvVar: model.apiKeyEnvVar,
    openaiCompatible: model.openaiCompatible,
    reasoningLevel: model.defaultReasoningLevel,
    source,
  };
}

/**
 * Deterministically adapt all agent targets to available discovered models.
 */
export function autoAdaptModels(
  targets: AgentModelTarget[],
  discovery: DiscoveryResult,
  format: string,
): ExportModelOverrides {
  if (discovery.models.length === 0) {
    return {};
  }

  const overrides: ExportModelOverrides = {};
  const agentsMap: Record<string, ResolvedModelSelection> = {};

  for (const target of targets) {
    const exactMatch = findMatchingModel(target.configuredModel, discovery.models);
    const selection = exactMatch
      ? toSelection(exactMatch, 'original')
      : toSelection(selectBestMatch(target.configuredModel, discovery.models, format), 'adapted');

    if (target.role === 'lead') {
      overrides.lead = selection;
    } else {
      agentsMap[target.key] = selection;
    }
  }

  if (Object.keys(agentsMap).length > 0) {
    overrides.agents = agentsMap;
  }

  return overrides;
}

/**
 * Resolve model overrides for an export invocation.
 * - Bypasses `system-prompt`.
 * - Honors explicit `--model <id>` even if discovery is empty.
 * - Throws `ModelDiscoveryError` if zero models are discovered and no `--model` is given.
 * - Launches wizard in interactive TTY when `--wizard` is set or any target is unset/unavailable.
 * - Auto-adapts deterministically in non-interactive mode.
 */
export async function resolveModelsForExport(options: ResolveModelsOptions): Promise<ExportModelOverrides> {
  if (options.format === 'system-prompt') {
    return {};
  }

  if (options.explicitModel && options.explicitModel.trim()) {
    const explicit = options.explicitModel.trim();
    const matched = findMatchingModel(explicit, options.discovery.models);
    const selection: ResolvedModelSelection = matched
      ? { ...toSelection(matched, 'explicit'), model: explicit }
      : { model: explicit, source: 'explicit' };

    const overrides: ExportModelOverrides = { lead: selection };
    const subAgents = options.targets.filter(t => t.role === 'sub-agent');
    if (subAgents.length > 0) {
      overrides.agents = {};
      for (const sub of subAgents) {
        overrides.agents[sub.key] = { ...selection };
      }
    }
    return overrides;
  }

  if (options.discovery.models.length === 0) {
    throw new ModelDiscoveryError(options.format, options.discovery.checkedSources);
  }

  const suggested = autoAdaptModels(options.targets, options.discovery, options.format);
  const hasUnsetOrUnavailable = options.targets.some(
    t => !t.configuredModel || !findMatchingModel(t.configuredModel, options.discovery.models),
  );

  const isTTY = options.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const shouldLaunchWizard = !options.noInteractive && isTTY && (Boolean(options.wizard) || hasUnsetOrUnavailable);

  if (shouldLaunchWizard && options.runWizard) {
    return options.runWizard({
      format: options.format,
      targets: options.targets,
      discovery: options.discovery,
      suggested,
    });
  }

  return suggested;
}
