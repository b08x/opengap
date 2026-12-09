import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { getStaticHarnessCatalog } from './harness-models.js';

export type ProviderSourceType = 'target-config' | 'env' | 'local';
export type ModelTier = 'fast' | 'balanced' | 'reasoning';
export type ModelCapability = 'tools' | 'reasoning' | 'vision' | 'structured_outputs';
export type ReasoningLevel = 'low' | 'medium' | 'high' | 'xhigh';

export interface DiscoveredModel {
  id: string;
  name?: string;
  providerId: string;
  source: ProviderSourceType;
  sourceLabel: string;
  tier?: ModelTier;
  contextLength?: number;
  promptPricePerMillion?: number;
  capabilities?: ModelCapability[];
  reasoningLevels?: ReasoningLevel[];
  defaultReasoningLevel?: ReasoningLevel;
  valueScore?: number;
  apiBase?: string;
  apiKeyEnvVar?: string;
  openaiCompatible?: boolean;
}

export interface DiscoveredProvider {
  id: string;
  name: string;
  source: ProviderSourceType;
  sourceLabel: string;
  apiBase?: string;
  apiKeyEnvVar?: string;
  openaiCompatible?: boolean;
  models: DiscoveredModel[];
}

export interface CheckedSources {
  configPaths: string[];
  envVars: string[];
  localEndpoints: string[];
}

export interface DiscoveryResult {
  providers: DiscoveredProvider[];
  models: DiscoveredModel[];
  checkedSources: CheckedSources;
}

export interface DiscoveryOptions {
  format: string;
  homeDir?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  openRouterTimeoutMs?: number;
  localTimeoutMs?: number;
  skipLocalProbe?: boolean;
}

interface CatalogModelSeed {
  id: string;
  name: string;
  tier: ModelTier;
  contextLength: number;
  promptPricePerMillion: number;
  capabilities: ModelCapability[];
}

const ENV_PROVIDER_CATALOG: Array<{
  envVars: string[];
  providerId: string;
  providerName: string;
  apiBase?: string;
  openaiCompatible: boolean;
  models: CatalogModelSeed[];
}> = [
  {
    envVars: ['OPENAI_API_KEY'],
    providerId: 'openai',
    providerName: 'OpenAI',
    apiBase: 'https://api.openai.com/v1',
    openaiCompatible: true,
    models: [
      {
        id: 'gpt-4o',
        name: 'GPT-4o',
        tier: 'balanced',
        contextLength: 128000,
        promptPricePerMillion: 2.5,
        capabilities: ['tools', 'vision', 'structured_outputs'],
      },
      {
        id: 'gpt-4o-mini',
        name: 'GPT-4o mini',
        tier: 'fast',
        contextLength: 128000,
        promptPricePerMillion: 0.15,
        capabilities: ['tools', 'vision', 'structured_outputs'],
      },
      {
        id: 'o3-mini',
        name: 'o3-mini',
        tier: 'reasoning',
        contextLength: 200000,
        promptPricePerMillion: 1.1,
        capabilities: ['tools', 'reasoning', 'structured_outputs'],
      },
    ],
  },
  {
    envVars: ['ANTHROPIC_API_KEY'],
    providerId: 'anthropic',
    providerName: 'Anthropic',
    openaiCompatible: false,
    models: [
      {
        id: 'claude-sonnet-4-20250514',
        name: 'Claude Sonnet 4',
        tier: 'balanced',
        contextLength: 200000,
        promptPricePerMillion: 3.0,
        capabilities: ['tools', 'vision', 'reasoning'],
      },
      {
        id: 'claude-3-5-sonnet-20241022',
        name: 'Claude 3.5 Sonnet',
        tier: 'balanced',
        contextLength: 200000,
        promptPricePerMillion: 3.0,
        capabilities: ['tools', 'vision'],
      },
      {
        id: 'claude-3-5-haiku-20241022',
        name: 'Claude 3.5 Haiku',
        tier: 'fast',
        contextLength: 200000,
        promptPricePerMillion: 0.8,
        capabilities: ['tools', 'vision'],
      },
    ],
  },
  {
    envVars: ['MISTRAL_API_KEY'],
    providerId: 'mistral',
    providerName: 'Mistral',
    apiBase: 'https://api.mistral.ai/v1',
    openaiCompatible: true,
    models: [
      {
        id: 'mistral-large-latest',
        name: 'Mistral Large',
        tier: 'balanced',
        contextLength: 128000,
        promptPricePerMillion: 2.0,
        capabilities: ['tools', 'structured_outputs'],
      },
      {
        id: 'devstral-small-2505',
        name: 'Devstral Small',
        tier: 'balanced',
        contextLength: 128000,
        promptPricePerMillion: 0.1,
        capabilities: ['tools'],
      },
      {
        id: 'codestral-latest',
        name: 'Codestral',
        tier: 'fast',
        contextLength: 256000,
        promptPricePerMillion: 0.3,
        capabilities: ['tools'],
      },
      {
        id: 'mistral-small-latest',
        name: 'Mistral Small',
        tier: 'fast',
        contextLength: 32000,
        promptPricePerMillion: 0.1,
        capabilities: ['tools'],
      },
    ],
  },
  {
    envVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    providerId: 'google',
    providerName: 'Google Gemini',
    apiBase: 'https://generativelanguage.googleapis.com/v1beta/openai',
    openaiCompatible: true,
    models: [
      {
        id: 'gemini-2.5-pro',
        name: 'Gemini 2.5 Pro',
        tier: 'reasoning',
        contextLength: 1000000,
        promptPricePerMillion: 1.25,
        capabilities: ['tools', 'vision', 'reasoning', 'structured_outputs'],
      },
      {
        id: 'gemini-2.5-flash',
        name: 'Gemini 2.5 Flash',
        tier: 'fast',
        contextLength: 1000000,
        promptPricePerMillion: 0.15,
        capabilities: ['tools', 'vision', 'reasoning', 'structured_outputs'],
      },
      {
        id: 'gemini-2.0-flash',
        name: 'Gemini 2.0 Flash',
        tier: 'fast',
        contextLength: 1000000,
        promptPricePerMillion: 0.1,
        capabilities: ['tools', 'vision', 'structured_outputs'],
      },
    ],
  },
  {
    envVars: ['DEEPSEEK_API_KEY'],
    providerId: 'deepseek',
    providerName: 'DeepSeek',
    apiBase: 'https://api.deepseek.com/v1',
    openaiCompatible: true,
    models: [
      {
        id: 'deepseek-chat',
        name: 'DeepSeek Chat',
        tier: 'balanced',
        contextLength: 64000,
        promptPricePerMillion: 0.27,
        capabilities: ['tools', 'structured_outputs'],
      },
      {
        id: 'deepseek-reasoner',
        name: 'DeepSeek Reasoner',
        tier: 'reasoning',
        contextLength: 64000,
        promptPricePerMillion: 0.55,
        capabilities: ['reasoning'],
      },
    ],
  },
  {
    envVars: ['GROQ_API_KEY'],
    providerId: 'groq',
    providerName: 'Groq',
    apiBase: 'https://api.groq.com/openai/v1',
    openaiCompatible: true,
    models: [
      {
        id: 'llama-3.3-70b-versatile',
        name: 'Llama 3.3 70B Versatile',
        tier: 'balanced',
        contextLength: 128000,
        promptPricePerMillion: 0.59,
        capabilities: ['tools'],
      },
      {
        id: 'llama-3.1-8b-instant',
        name: 'Llama 3.1 8B Instant',
        tier: 'fast',
        contextLength: 128000,
        promptPricePerMillion: 0.05,
        capabilities: ['tools'],
      },
    ],
  },
  {
    envVars: ['XAI_API_KEY'],
    providerId: 'xai',
    providerName: 'xAI',
    apiBase: 'https://api.x.ai/v1',
    openaiCompatible: true,
    models: [
      {
        id: 'grok-3',
        name: 'Grok 3',
        tier: 'balanced',
        contextLength: 131072,
        promptPricePerMillion: 3.0,
        capabilities: ['tools', 'structured_outputs'],
      },
      {
        id: 'grok-3-mini',
        name: 'Grok 3 Mini',
        tier: 'reasoning',
        contextLength: 131072,
        promptPricePerMillion: 0.3,
        capabilities: ['tools', 'reasoning'],
      },
    ],
  },
  {
    envVars: ['GITHUB_TOKEN', 'GH_TOKEN'],
    providerId: 'github',
    providerName: 'GitHub Models',
    apiBase: 'https://models.inference.ai.azure.com',
    openaiCompatible: true,
    models: [
      {
        id: 'openai/gpt-4o',
        name: 'GPT-4o (GitHub)',
        tier: 'balanced',
        contextLength: 128000,
        promptPricePerMillion: 0,
        capabilities: ['tools', 'vision'],
      },
      {
        id: 'openai/gpt-4o-mini',
        name: 'GPT-4o mini (GitHub)',
        tier: 'fast',
        contextLength: 128000,
        promptPricePerMillion: 0,
        capabilities: ['tools', 'vision'],
      },
    ],
  },
];

const CURATED_OPENROUTER_MODELS: CatalogModelSeed[] = [
  {
    id: 'anthropic/claude-sonnet-4',
    name: 'Claude Sonnet 4',
    tier: 'balanced',
    contextLength: 200000,
    promptPricePerMillion: 3.0,
    capabilities: ['tools', 'vision', 'reasoning'],
  },
  {
    id: 'openai/gpt-4o',
    name: 'GPT-4o',
    tier: 'balanced',
    contextLength: 128000,
    promptPricePerMillion: 2.5,
    capabilities: ['tools', 'vision', 'structured_outputs'],
  },
  {
    id: 'google/gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    tier: 'fast',
    contextLength: 1000000,
    promptPricePerMillion: 0.15,
    capabilities: ['tools', 'vision', 'reasoning', 'structured_outputs'],
  },
  {
    id: 'deepseek/deepseek-chat-v3-0324',
    name: 'DeepSeek V3',
    tier: 'balanced',
    contextLength: 163840,
    promptPricePerMillion: 0.27,
    capabilities: ['tools', 'structured_outputs'],
  },
];

/**
 * Score a model by correlating context window size with prompt pricing scale
 * and capability richness. Higher is better value.
 */
export function computeModelValueScore(
  contextLength = 8192,
  promptPricePerMillion = 1.0,
  capabilities: ModelCapability[] = [],
): number {
  const ctxFactor = Math.log2(Math.max(contextLength, 1024));
  const priceDenom = Math.log10(Math.max(promptPricePerMillion, 0.05) + 1.5);
  const capBonus = capabilities.length * 0.6;
  return Number((ctxFactor / priceDenom + capBonus).toFixed(4));
}

export function inferModelTier(id: string, capabilities: ModelCapability[] = []): ModelTier {
  const lower = id.toLowerCase();
  if (
    lower.includes('reasoner') ||
    lower.includes('thinking') ||
    lower.startsWith('o1') ||
    lower.startsWith('o3') ||
    lower.startsWith('o4') ||
    lower.includes('/o1') ||
    lower.includes('/o3') ||
    lower.includes('pro') ||
    capabilities.includes('reasoning')
  ) {
    return 'reasoning';
  }
  if (
    lower.includes('mini') ||
    lower.includes('flash') ||
    lower.includes('haiku') ||
    lower.includes('small') ||
    lower.includes('instant') ||
    lower.includes('8b')
  ) {
    return 'fast';
  }
  return 'balanced';
}

function readFileSafe(filePath: string): string | null {
  try {
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, 'utf-8');
  } catch {
    return null;
  }
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  const raw = readFileSafe(filePath);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

interface TomlBlock {
  header: string;
  isArrayTable: boolean;
  values: Record<string, string>;
}

/**
 * Permissive line-based TOML reader that handles [table] and [[array_table]]
 * blocks for config discovery without failing on unsupported TOML features.
 */
function parsePermissiveToml(content: string): {
  root: Record<string, string>;
  blocks: TomlBlock[];
} {
  const root: Record<string, string> = {};
  const blocks: TomlBlock[] = [];
  let currentBlock: TomlBlock | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    if (line.startsWith('[[') && line.endsWith(']]')) {
      currentBlock = {
        header: line.slice(2, -2).trim(),
        isArrayTable: true,
        values: {},
      };
      blocks.push(currentBlock);
      continue;
    }

    if (line.startsWith('[') && line.endsWith(']')) {
      currentBlock = {
        header: line.slice(1, -1).trim(),
        isArrayTable: false,
        values: {},
      };
      blocks.push(currentBlock);
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim().replace(/^["']|["']$/g, '');
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (currentBlock) {
      currentBlock.values[key] = val;
    } else {
      root[key] = val;
    }
  }

  return { root, blocks };
}

function discoverFromVibeConfig(
  home: string,
  env: Record<string, string | undefined>,
  checkedConfigPaths: string[],
): DiscoveredProvider[] {
  const vibeHome = env.VIBE_HOME ? resolve(env.VIBE_HOME) : join(home, '.vibe');
  const configPath = join(vibeHome, 'config.toml');
  checkedConfigPaths.push(configPath);

  const raw = readFileSafe(configPath);
  if (!raw) return [];

  const { root, blocks } = parsePermissiveToml(raw);
  const providersMap = new Map<string, DiscoveredProvider>();

  const ensureProvider = (
    id: string,
    opts?: { apiBase?: string; apiKeyEnvVar?: string; openaiCompatible?: boolean },
  ): DiscoveredProvider => {
    const existing = providersMap.get(id);
    if (existing) {
      if (opts?.apiBase && !existing.apiBase) existing.apiBase = opts.apiBase;
      if (opts?.apiKeyEnvVar && !existing.apiKeyEnvVar) existing.apiKeyEnvVar = opts.apiKeyEnvVar;
      if (opts?.openaiCompatible !== undefined) existing.openaiCompatible = opts.openaiCompatible;
      return existing;
    }
    const created: DiscoveredProvider = {
      id,
      name: id,
      source: 'target-config',
      sourceLabel: configPath,
      apiBase: opts?.apiBase,
      apiKeyEnvVar: opts?.apiKeyEnvVar,
      openaiCompatible: opts?.openaiCompatible ?? true,
      models: [],
    };
    providersMap.set(id, created);
    return created;
  };

  for (const block of blocks) {
    if (block.header === 'providers' && block.isArrayTable) {
      const name = block.values.name;
      if (!name) continue;
      ensureProvider(name, {
        apiBase: block.values.api_base,
        apiKeyEnvVar: block.values.api_key_env_var,
        openaiCompatible: true,
      });
    }
  }

  for (const block of blocks) {
    if (block.header === 'models' && block.isArrayTable) {
      const modelId = block.values.name || block.values.alias;
      if (!modelId) continue;
      const providerId = block.values.provider || 'vibe';
      const prov = ensureProvider(providerId);
      prov.models.push({
        id: modelId,
        name: block.values.alias || modelId,
        providerId,
        source: 'target-config',
        sourceLabel: configPath,
        tier: inferModelTier(modelId),
        apiBase: prov.apiBase,
        apiKeyEnvVar: prov.apiKeyEnvVar,
        openaiCompatible: prov.openaiCompatible,
      });
    } else if (block.header === 'model' && !block.isArrayTable) {
      const modelId = block.values.model || block.values.name;
      if (!modelId) continue;
      const providerId = block.values.provider || 'mistral';
      const prov = ensureProvider(providerId);
      prov.models.push({
        id: modelId,
        providerId,
        source: 'target-config',
        sourceLabel: configPath,
        tier: inferModelTier(modelId),
        apiBase: prov.apiBase,
        apiKeyEnvVar: prov.apiKeyEnvVar,
        openaiCompatible: prov.openaiCompatible,
      });
    }
  }

  const activeModel = root.active_model || root.model;
  if (activeModel) {
    const firstProv = providersMap.values().next().value;
    const providerId = firstProv?.id ?? 'mistral';
    const prov = ensureProvider(providerId);
    if (!prov.models.some(m => m.id === activeModel)) {
      prov.models.unshift({
        id: activeModel,
        providerId,
        source: 'target-config',
        sourceLabel: configPath,
        tier: inferModelTier(activeModel),
        apiBase: prov.apiBase,
        apiKeyEnvVar: prov.apiKeyEnvVar,
        openaiCompatible: prov.openaiCompatible,
      });
    }
  }

  return Array.from(providersMap.values()).filter(p => p.models.length > 0 || Boolean(p.apiBase));
}

function discoverFromCodexConfig(
  home: string,
  cwd: string,
  env: Record<string, string | undefined>,
  checkedConfigPaths: string[],
): DiscoveredProvider[] {
  const codexHome = env.CODEX_HOME ? resolve(env.CODEX_HOME) : join(home, '.codex');
  const tomlPath = join(codexHome, 'config.toml');
  const jsonPaths = [join(cwd, 'codex.json'), join(codexHome, 'codex.json')];
  const providers: DiscoveredProvider[] = [];

  checkedConfigPaths.push(tomlPath);
  const rawToml = readFileSafe(tomlPath);
  if (rawToml) {
    const { root, blocks } = parsePermissiveToml(rawToml);
    const providerId = root.model_provider || 'openai';
    const providerBlock = blocks.find(b => b.header === `model_providers.${providerId}`);
    if (root.model) {
      providers.push({
        id: providerId,
        name: providerId,
        source: 'target-config',
        sourceLabel: tomlPath,
        apiBase: providerBlock?.values.base_url,
        apiKeyEnvVar: providerBlock?.values.env_key,
        openaiCompatible: true,
        models: [
          {
            id: root.model,
            providerId,
            source: 'target-config',
            sourceLabel: tomlPath,
            tier: inferModelTier(root.model),
            apiBase: providerBlock?.values.base_url,
            apiKeyEnvVar: providerBlock?.values.env_key,
            openaiCompatible: true,
          },
        ],
      });
    }
  }

  for (const jsonPath of jsonPaths) {
    checkedConfigPaths.push(jsonPath);
    const data = readJsonSafe(jsonPath);
    if (data && typeof data.model === 'string' && data.model.trim()) {
      const providerId = typeof data.provider === 'string' ? data.provider : 'openai';
      providers.push({
        id: providerId,
        name: providerId,
        source: 'target-config',
        sourceLabel: jsonPath,
        openaiCompatible: true,
        models: [
          {
            id: data.model.trim(),
            providerId,
            source: 'target-config',
            sourceLabel: jsonPath,
            tier: inferModelTier(data.model.trim()),
            openaiCompatible: true,
          },
        ],
      });
    }
  }

  return providers;
}

function discoverFromOpenCodeConfig(
  home: string,
  cwd: string,
  checkedConfigPaths: string[],
): DiscoveredProvider[] {
  const paths = [join(home, '.config', 'opencode', 'opencode.json'), join(cwd, 'opencode.json')];
  const providers: DiscoveredProvider[] = [];

  for (const configPath of paths) {
    checkedConfigPaths.push(configPath);
    const data = readJsonSafe(configPath);
    if (!data) continue;

    if (typeof data.model === 'string' && data.model.trim()) {
      const modelStr = data.model.trim();
      const providerId = modelStr.includes('/') ? modelStr.split('/')[0]! : 'opencode';
      providers.push({
        id: providerId,
        name: providerId,
        source: 'target-config',
        sourceLabel: configPath,
        openaiCompatible: providerId !== 'anthropic',
        models: [
          {
            id: modelStr,
            providerId,
            source: 'target-config',
            sourceLabel: configPath,
            tier: inferModelTier(modelStr),
          },
        ],
      });
    }

    if (data.provider && typeof data.provider === 'object') {
      for (const [provId, provVal] of Object.entries(data.provider as Record<string, unknown>)) {
        if (!provVal || typeof provVal !== 'object') continue;
        const provObj = provVal as Record<string, unknown>;
        const modelsObj = provObj.models;
        const models: DiscoveredModel[] = [];
        if (modelsObj && typeof modelsObj === 'object') {
          for (const modelKey of Object.keys(modelsObj as Record<string, unknown>)) {
            models.push({
              id: modelKey,
              providerId: provId,
              source: 'target-config',
              sourceLabel: configPath,
              tier: inferModelTier(modelKey),
            });
          }
        }
        if (models.length > 0) {
          providers.push({
            id: provId,
            name: provId,
            source: 'target-config',
            sourceLabel: configPath,
            models,
          });
        }
      }
    }
  }

  return providers;
}

function discoverFromJsonModelConfig(
  paths: string[],
  defaultProviderId: string,
  checkedConfigPaths: string[],
): DiscoveredProvider[] {
  const providers: DiscoveredProvider[] = [];
  for (const configPath of paths) {
    checkedConfigPaths.push(configPath);
    const data = readJsonSafe(configPath);
    if (!data) continue;

    let modelId: string | undefined;
    if (typeof data.model === 'string') {
      modelId = data.model;
    } else if (data.model && typeof data.model === 'object' && typeof (data.model as Record<string, unknown>).name === 'string') {
      modelId = (data.model as Record<string, unknown>).name as string;
    }

    const envObj = data.env && typeof data.env === 'object' ? (data.env as Record<string, unknown>) : undefined;
    if (!modelId && envObj && typeof envObj.ANTHROPIC_MODEL === 'string') {
      modelId = envObj.ANTHROPIC_MODEL;
    }

    if (modelId && modelId.trim()) {
      providers.push({
        id: defaultProviderId,
        name: defaultProviderId,
        source: 'target-config',
        sourceLabel: configPath,
        openaiCompatible: defaultProviderId !== 'anthropic',
        models: [
          {
            id: modelId.trim(),
            providerId: defaultProviderId,
            source: 'target-config',
            sourceLabel: configPath,
            tier: inferModelTier(modelId.trim()),
          },
        ],
      });
    }
  }
  return providers;
}

function discoverFromTargetConfig(
  format: string,
  home: string,
  cwd: string,
  env: Record<string, string | undefined>,
  checkedConfigPaths: string[],
): DiscoveredProvider[] {
  switch (format) {
    case 'vibe':
      return discoverFromVibeConfig(home, env, checkedConfigPaths);
    case 'codex':
      return discoverFromCodexConfig(home, cwd, env, checkedConfigPaths);
    case 'opencode':
      return discoverFromOpenCodeConfig(home, cwd, checkedConfigPaths);
    case 'gemini':
      return discoverFromJsonModelConfig([join(home, '.gemini', 'settings.json')], 'google', checkedConfigPaths);
    case 'claude-code':
      return discoverFromJsonModelConfig([join(home, '.claude', 'settings.json')], 'anthropic', checkedConfigPaths);
    case 'antigravity':
      return discoverFromJsonModelConfig(
        [
          join(home, '.antigravity', 'config.json'),
          join(home, '.config', 'antigravity', 'settings.json'),
          join(home, '.gemini', 'antigravity', 'settings.json'),
        ],
        'google',
        checkedConfigPaths,
      );
    case 'cursor':
      return discoverFromJsonModelConfig(
        [
          join(home, '.cursor', 'cli-config.json'),
          join(home, '.cursor', 'settings.json'),
          join(cwd, '.cursor', 'settings.json'),
        ],
        'cursor',
        checkedConfigPaths,
      );
    case 'openclaw':
      return discoverFromJsonModelConfig([join(home, '.openclaw', 'openclaw.json')], 'openclaw', checkedConfigPaths);
    case 'nanobot':
      return discoverFromJsonModelConfig([join(home, '.nanobot', 'config.json')], 'nanobot', checkedConfigPaths);
    default:
      return [];
  }
}

async function fetchOpenRouterModels(
  fetchFn: typeof fetch,
  timeoutMs: number,
  sourceLabel: string,
): Promise<DiscoveredModel[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetchFn('https://openrouter.ai/api/v1/models', {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    }).finally(() => clearTimeout(timer));

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        context_length?: number;
        pricing?: { prompt?: string };
        supported_parameters?: string[];
        architecture?: { input_modalities?: string[] };
      }>;
    };

    if (!Array.isArray(payload.data) || payload.data.length === 0) {
      throw new Error('Empty OpenRouter response');
    }

    const parsed: DiscoveredModel[] = [];
    for (const item of payload.data) {
      if (!item.id || typeof item.id !== 'string') continue;
      const contextLength = typeof item.context_length === 'number' && item.context_length > 0 ? item.context_length : 8192;
      const rawPrompt = item.pricing?.prompt !== undefined ? Number.parseFloat(item.pricing.prompt) : NaN;
      const promptPricePerMillion = Number.isFinite(rawPrompt) && rawPrompt >= 0 ? Number((rawPrompt * 1_000_000).toFixed(4)) : 1.0;

      const capabilities: ModelCapability[] = [];
      const params = Array.isArray(item.supported_parameters) ? item.supported_parameters : [];
      if (params.includes('tools')) capabilities.push('tools');
      if (params.includes('reasoning') || params.includes('include_reasoning')) capabilities.push('reasoning');
      if (params.includes('structured_outputs') || params.includes('response_format')) capabilities.push('structured_outputs');
      if (Array.isArray(item.architecture?.input_modalities) && item.architecture.input_modalities.includes('image')) {
        capabilities.push('vision');
      }

      parsed.push({
        id: item.id,
        name: item.name ?? item.id,
        providerId: 'openrouter',
        source: 'env',
        sourceLabel,
        tier: inferModelTier(item.id, capabilities),
        contextLength,
        promptPricePerMillion,
        capabilities,
        reasoningLevels: capabilities.includes('reasoning') ? ['low', 'medium', 'high'] : undefined,
        valueScore: computeModelValueScore(contextLength, promptPricePerMillion, capabilities),
        apiBase: 'https://openrouter.ai/api/v1',
        apiKeyEnvVar: 'OPENROUTER_API_KEY',
        openaiCompatible: true,
      });
    }

    if (parsed.length === 0) {
      throw new Error('No valid models in OpenRouter response');
    }

    parsed.sort((a, b) => (b.valueScore ?? 0) - (a.valueScore ?? 0));
    return parsed;
  } catch {
    return CURATED_OPENROUTER_MODELS.map(seed => ({
      ...seed,
      providerId: 'openrouter',
      source: 'env' as const,
      sourceLabel: `${sourceLabel} (curated fallback)`,
      valueScore: computeModelValueScore(seed.contextLength, seed.promptPricePerMillion, seed.capabilities),
      apiBase: 'https://openrouter.ai/api/v1',
      apiKeyEnvVar: 'OPENROUTER_API_KEY',
      openaiCompatible: true,
    }));
  }
}

async function probeOllama(
  fetchFn: typeof fetch,
  timeoutMs: number,
  endpoint: string,
): Promise<DiscoveredProvider | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetchFn(`${endpoint}/api/tags`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    }).finally(() => clearTimeout(timer));

    if (!response.ok) return null;
    const data = (await response.json()) as { models?: Array<{ name?: string; model?: string }> };
    if (!Array.isArray(data.models) || data.models.length === 0) return null;

    const models: DiscoveredModel[] = [];
    for (const m of data.models) {
      const id = m.name || m.model;
      if (!id) continue;
      models.push({
        id,
        name: id,
        providerId: 'ollama',
        source: 'local',
        sourceLabel: endpoint,
        tier: inferModelTier(id),
        apiBase: `${endpoint}/v1`,
        openaiCompatible: true,
      });
    }
    if (models.length === 0) return null;

    return {
      id: 'ollama',
      name: 'Ollama',
      source: 'local',
      sourceLabel: endpoint,
      apiBase: `${endpoint}/v1`,
      openaiCompatible: true,
      models,
    };
  } catch {
    return null;
  }
}

async function probeOpenAiCompatibleEndpoint(
  fetchFn: typeof fetch,
  timeoutMs: number,
  baseUrl: string,
  providerId: string,
  sourceLabel: string,
): Promise<DiscoveredProvider | null> {
  const normalized = baseUrl.replace(/\/+$/, '');
  const modelsUrl = normalized.endsWith('/v1') ? `${normalized}/models` : `${normalized}/v1/models`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetchFn(modelsUrl, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    }).finally(() => clearTimeout(timer));

    if (!response.ok) return null;
    const data = (await response.json()) as { data?: Array<{ id?: string }> };
    if (!Array.isArray(data.data) || data.data.length === 0) return null;

    const models: DiscoveredModel[] = [];
    for (const m of data.data) {
      if (!m.id) continue;
      models.push({
        id: m.id,
        providerId,
        source: 'local',
        sourceLabel,
        tier: inferModelTier(m.id),
        apiBase: normalized,
        openaiCompatible: true,
      });
    }
    if (models.length === 0) return null;

    return {
      id: providerId,
      name: providerId,
      source: 'local',
      sourceLabel,
      apiBase: normalized,
      openaiCompatible: true,
      models,
    };
  } catch {
    return null;
  }
}

function isProviderSupportedByFormat(
  format: string,
  provider: DiscoveredProvider,
  targetConfigProviderIds: Set<string>,
  hasOpenRouterInBaseUrl: boolean,
): boolean {
  if (provider.source === 'target-config' || targetConfigProviderIds.has(provider.id)) {
    return true;
  }

  switch (format) {
    case 'codex':
      if (provider.id === 'openai' || provider.id === 'ollama' || provider.id === 'lm-studio' || provider.id === 'openai-compatible') {
        return true;
      }
      if (provider.id === 'openrouter' && hasOpenRouterInBaseUrl) {
        return true;
      }
      return false;

    case 'vibe':
      return Boolean(provider.openaiCompatible);

    case 'antigravity':
    case 'gemini':
      return provider.id === 'google';

    case 'claude-code':
      return provider.id === 'anthropic';

    case 'github':
    case 'copilot':
      return provider.id === 'github' || provider.id === 'openai' || provider.id === 'anthropic' || provider.id === 'google';

    default:
      return true;
  }
}

/**
 * Discover available model providers and models for an export target.
 * Checks target harness config first, then environment variables (including
 * live OpenRouter fetching), then local runtimes.
 */
export async function discoverModels(options: DiscoveryOptions): Promise<DiscoveryResult> {
  const home = options.homeDir ?? homedir();
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const openRouterTimeoutMs = options.openRouterTimeoutMs ?? 2500;
  const localTimeoutMs = options.localTimeoutMs ?? 350;

  const checkedSources: CheckedSources = {
    configPaths: [],
    envVars: [],
    localEndpoints: [],
  };

  const providers: DiscoveredProvider[] = [];

  // 1. Target harness config
  const targetConfigProviders = discoverFromTargetConfig(
    options.format,
    home,
    cwd,
    env,
    checkedSources.configPaths,
  );
  providers.push(...targetConfigProviders);

  // 2. Environment variable API keys
  for (const entry of ENV_PROVIDER_CATALOG) {
    checkedSources.envVars.push(...entry.envVars);
    const matchedVar = entry.envVars.find(v => Boolean(env[v]?.trim()));
    if (!matchedVar) continue;

    const apiBase =
      entry.providerId === 'openai' && env.OPENAI_BASE_URL?.trim()
        ? env.OPENAI_BASE_URL.trim()
        : entry.apiBase;

    const models: DiscoveredModel[] = entry.models.map(seed => ({
      ...seed,
      providerId: entry.providerId,
      source: 'env',
      sourceLabel: matchedVar,
      reasoningLevels: seed.capabilities.includes('reasoning') ? ['low', 'medium', 'high'] : undefined,
      valueScore: computeModelValueScore(seed.contextLength, seed.promptPricePerMillion, seed.capabilities),
      apiBase,
      apiKeyEnvVar: matchedVar,
      openaiCompatible: entry.openaiCompatible,
    }));

    providers.push({
      id: entry.providerId,
      name: entry.providerName,
      source: 'env',
      sourceLabel: matchedVar,
      apiBase,
      apiKeyEnvVar: matchedVar,
      openaiCompatible: entry.openaiCompatible,
      models,
    });
  }

  // OpenRouter live fetch when OPENROUTER_API_KEY is set or OpenRouter is in target config
  checkedSources.envVars.push('OPENROUTER_API_KEY');
  const hasOpenRouterEnv = Boolean(env.OPENROUTER_API_KEY?.trim());
  const hasOpenRouterConfig = targetConfigProviders.some(
    p => p.id === 'openrouter' || (p.apiBase && p.apiBase.includes('openrouter.ai')),
  );

  if (hasOpenRouterEnv || hasOpenRouterConfig) {
    const sourceLabel = hasOpenRouterEnv ? 'OPENROUTER_API_KEY' : 'target-config (openrouter)';
    const orModels = await fetchOpenRouterModels(fetchFn, openRouterTimeoutMs, sourceLabel);
    providers.push({
      id: 'openrouter',
      name: 'OpenRouter',
      source: hasOpenRouterEnv ? 'env' : 'target-config',
      sourceLabel,
      apiBase: 'https://openrouter.ai/api/v1',
      apiKeyEnvVar: 'OPENROUTER_API_KEY',
      openaiCompatible: true,
      models: orModels,
    });
  }

  // 3. Local runtimes (Ollama + custom OpenAI-compatible endpoints)
  if (!options.skipLocalProbe) {
    const ollamaEndpoint = env.OLLAMA_HOST?.trim() || 'http://127.0.0.1:11434';
    checkedSources.localEndpoints.push(ollamaEndpoint);

    const localTasks: Array<Promise<DiscoveredProvider | null>> = [
      probeOllama(fetchFn, localTimeoutMs, ollamaEndpoint),
    ];

    const url = env.OPENAI_BASE_URL?.trim();
    const isOpenRouterBaseUrl = Boolean(url && url.includes('openrouter.ai'));

    checkedSources.envVars.push('OPENAI_BASE_URL', 'LM_STUDIO_URL');
    if (url && !(isOpenRouterBaseUrl && (hasOpenRouterEnv || hasOpenRouterConfig))) {
      checkedSources.localEndpoints.push(url);
      localTasks.push(probeOpenAiCompatibleEndpoint(fetchFn, localTimeoutMs, url, 'openai-compatible', 'OPENAI_BASE_URL'));
    }
    if (env.LM_STUDIO_URL?.trim()) {
      const lmUrl = env.LM_STUDIO_URL.trim();
      checkedSources.localEndpoints.push(lmUrl);
      localTasks.push(probeOpenAiCompatibleEndpoint(fetchFn, localTimeoutMs, lmUrl, 'lm-studio', 'LM_STUDIO_URL'));
    }

    const localResults = await Promise.all(localTasks);
    for (const res of localResults) {
      if (res) providers.push(res);
    }
  }

  // Scope discovered providers to those actually supported by the target harness
  const targetConfigProviderIds = new Set(targetConfigProviders.map(p => p.id));
  const hasOpenRouterInBaseUrl = Boolean(env.OPENAI_BASE_URL?.includes('openrouter.ai'));
  const scopedProviders = providers.filter(p =>
    isProviderSupportedByFormat(options.format, p, targetConfigProviderIds, hasOpenRouterInBaseUrl),
  );

  // Supplement with static harness model catalog when the harness itself is configured/authenticated
  const hasRelevantHarnessAuth =
    targetConfigProviders.length > 0 ||
    (options.format === 'codex' && Boolean(env.OPENAI_API_KEY?.trim())) ||
    (options.format === 'vibe' && Boolean(env.MISTRAL_API_KEY?.trim())) ||
    (options.format === 'antigravity' && Boolean(env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim()));

  if (hasRelevantHarnessAuth) {
    const catalogSource: ProviderSourceType = targetConfigProviders.length > 0 ? 'target-config' : 'env';
    const staticModels = getStaticHarnessCatalog(options.format, catalogSource);
    if (staticModels.length > 0) {
      const grouped = new Map<string, DiscoveredModel[]>();
      for (const m of staticModels) {
        const list = grouped.get(m.providerId) ?? [];
        list.push(m);
        grouped.set(m.providerId, list);
      }
      for (const [provId, provModels] of grouped.entries()) {
        const existing = scopedProviders.find(p => p.id === provId);
        if (existing) {
          for (const m of provModels) {
            if (!existing.models.some(em => em.id === m.id)) {
              existing.models.push(m);
            }
          }
        } else {
          scopedProviders.push({
            id: provId,
            name: provId,
            source: catalogSource,
            sourceLabel: provModels[0]!.sourceLabel,
            openaiCompatible: provModels[0]!.openaiCompatible,
            models: provModels,
          });
        }
      }
    }
  }

  // Deduplicate checkedSources lists while preserving order
  checkedSources.configPaths = Array.from(new Set(checkedSources.configPaths));
  checkedSources.envVars = Array.from(new Set(checkedSources.envVars));
  checkedSources.localEndpoints = Array.from(new Set(checkedSources.localEndpoints));

  // Flatten models preserving discovery priority (target-config > env > local)
  const models: DiscoveredModel[] = [];
  const seenModelKeys = new Set<string>();
  for (const prov of scopedProviders) {
    for (const model of prov.models) {
      const key = `${model.providerId}::${model.id}`;
      if (seenModelKeys.has(key)) continue;
      seenModelKeys.add(key);
      models.push(model);
    }
  }

  return { providers: scopedProviders, models, checkedSources };
}
