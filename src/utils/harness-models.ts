import type { DiscoveredModel, ModelCapability, ModelTier, ProviderSourceType, ReasoningLevel } from './model-discovery.js';

export interface StaticHarnessModelSeed {
  id: string;
  name: string;
  providerId: string;
  tier: ModelTier;
  contextLength: number;
  promptPricePerMillion?: number;
  capabilities: ModelCapability[];
  reasoningLevels?: ReasoningLevel[];
  defaultReasoningLevel?: ReasoningLevel;
}

export const CODEX_HARNESS_MODELS: StaticHarnessModelSeed[] = [
  {
    id: 'gpt-6.2-astra',
    name: 'GPT-6.2 Astra',
    providerId: 'openai',
    tier: 'reasoning',
    contextLength: 500000,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningLevel: 'high',
  },
  {
    id: 'gpt-6.1-sol',
    name: 'GPT-6.1 Sol',
    providerId: 'openai',
    tier: 'balanced',
    contextLength: 500000,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'gpt-6-luna',
    name: 'GPT-6 Luna',
    providerId: 'openai',
    tier: 'fast',
    contextLength: 256000,
    capabilities: ['tools', 'vision', 'structured_outputs'],
  },
  {
    id: 'gpt-5.5',
    name: 'GPT-5.5',
    providerId: 'openai',
    tier: 'balanced',
    contextLength: 256000,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'o4-mini',
    name: 'o4-mini',
    providerId: 'openai',
    tier: 'reasoning',
    contextLength: 200000,
    promptPricePerMillion: 1.1,
    capabilities: ['tools', 'reasoning', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'o3',
    name: 'o3',
    providerId: 'openai',
    tier: 'reasoning',
    contextLength: 200000,
    promptPricePerMillion: 2.0,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningLevel: 'high',
  },
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    providerId: 'openai',
    tier: 'balanced',
    contextLength: 128000,
    promptPricePerMillion: 2.5,
    capabilities: ['tools', 'vision', 'structured_outputs'],
  },
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o mini',
    providerId: 'openai',
    tier: 'fast',
    contextLength: 128000,
    promptPricePerMillion: 0.15,
    capabilities: ['tools', 'vision', 'structured_outputs'],
  },
];

export const VIBE_HARNESS_MODELS: StaticHarnessModelSeed[] = [
  {
    id: 'devstral-2',
    name: 'Devstral 2 (123B)',
    providerId: 'mistral',
    tier: 'reasoning',
    contextLength: 256000,
    promptPricePerMillion: 0.4,
    capabilities: ['tools', 'reasoning', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'devstral-small-2',
    name: 'Devstral Small 2 (24B)',
    providerId: 'mistral',
    tier: 'fast',
    contextLength: 256000,
    promptPricePerMillion: 0.1,
    capabilities: ['tools', 'structured_outputs'],
  },
  {
    id: 'devstral-small-2505',
    name: 'Devstral Small (2505)',
    providerId: 'mistral',
    tier: 'fast',
    contextLength: 128000,
    promptPricePerMillion: 0.1,
    capabilities: ['tools'],
  },
  {
    id: 'mistral-medium-3.5',
    name: 'Mistral Medium 3.5',
    providerId: 'mistral',
    tier: 'balanced',
    contextLength: 128000,
    promptPricePerMillion: 0.4,
    capabilities: ['tools', 'structured_outputs'],
  },
  {
    id: 'mistral-large-latest',
    name: 'Mistral Large',
    providerId: 'mistral',
    tier: 'balanced',
    contextLength: 128000,
    promptPricePerMillion: 2.0,
    capabilities: ['tools', 'structured_outputs'],
  },
  {
    id: 'codestral-latest',
    name: 'Codestral',
    providerId: 'mistral',
    tier: 'fast',
    contextLength: 256000,
    promptPricePerMillion: 0.3,
    capabilities: ['tools'],
  },
];

export const ANTIGRAVITY_HARNESS_MODELS: StaticHarnessModelSeed[] = [
  {
    id: 'Gemini 4 Hydrogen (High)',
    name: 'Gemini 4 Hydrogen (High)',
    providerId: 'google',
    tier: 'reasoning',
    contextLength: 1000000,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningLevel: 'high',
  },
  {
    id: 'Gemini 4 Hydrogen (Medium)',
    name: 'Gemini 4 Hydrogen (Medium)',
    providerId: 'google',
    tier: 'balanced',
    contextLength: 1000000,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'Gemini 4 Hydrogen (Low)',
    name: 'Gemini 4 Hydrogen (Low)',
    providerId: 'google',
    tier: 'fast',
    contextLength: 1000000,
    capabilities: ['tools', 'vision', 'structured_outputs'],
  },
  {
    id: 'Gemini 4 Argon',
    name: 'Gemini 4 Argon',
    providerId: 'google',
    tier: 'reasoning',
    contextLength: 1000000,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
  },
  {
    id: 'Gemini 4 Neon',
    name: 'Gemini 4 Neon',
    providerId: 'google',
    tier: 'balanced',
    contextLength: 1000000,
    capabilities: ['tools', 'vision', 'structured_outputs'],
  },
  {
    id: 'Gemini 4 Carbon',
    name: 'Gemini 4 Carbon',
    providerId: 'google',
    tier: 'fast',
    contextLength: 1000000,
    capabilities: ['tools', 'vision', 'structured_outputs'],
  },
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    providerId: 'google',
    tier: 'reasoning',
    contextLength: 1000000,
    promptPricePerMillion: 1.25,
    capabilities: ['tools', 'reasoning', 'vision', 'structured_outputs'],
  },
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    providerId: 'google',
    tier: 'fast',
    contextLength: 1000000,
    promptPricePerMillion: 0.15,
    capabilities: ['tools', 'vision', 'reasoning', 'structured_outputs'],
  },
  {
    id: 'Claude Sonnet 5.5 Thinking',
    name: 'Claude Sonnet 5.5 Thinking',
    providerId: 'anthropic',
    tier: 'reasoning',
    contextLength: 200000,
    capabilities: ['tools', 'reasoning', 'vision'],
  },
  {
    id: 'Claude Opus 5.5',
    name: 'Claude Opus 5.5',
    providerId: 'anthropic',
    tier: 'reasoning',
    contextLength: 200000,
    capabilities: ['tools', 'reasoning', 'vision'],
  },
  {
    id: 'GPT-OSS-120b',
    name: 'GPT-OSS 120B',
    providerId: 'openai-compatible',
    tier: 'balanced',
    contextLength: 128000,
    capabilities: ['tools', 'structured_outputs'],
  },
];

export function getStaticHarnessCatalog(
  format: string,
  source: ProviderSourceType = 'target-config',
): DiscoveredModel[] {
  const mapSeeds = (seeds: StaticHarnessModelSeed[], label: string): DiscoveredModel[] =>
    seeds.map(seed => ({
      ...seed,
      source,
      sourceLabel: label,
      openaiCompatible: seed.providerId === 'openai' || seed.providerId === 'mistral' || seed.providerId === 'openai-compatible',
    }));

  switch (format) {
    case 'codex':
      return mapSeeds(CODEX_HARNESS_MODELS, 'codex harness catalog');
    case 'vibe':
      return mapSeeds(VIBE_HARNESS_MODELS, 'vibe harness catalog');
    case 'antigravity':
      return mapSeeds(ANTIGRAVITY_HARNESS_MODELS, 'antigravity harness catalog');
    default:
      return [];
  }
}
