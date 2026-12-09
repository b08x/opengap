import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runModelWizard, renderWizardSummary, type PromptRunner } from './model-wizard.js';
import {
  buildOverridesFromTuiState,
  createTuiState,
  reduceTuiKey,
  renderFullScreenWizard,
} from './model-wizard-tui.js';
import type { WizardContext } from './model-adaptation.js';

const BASE_CONTEXT: WizardContext = {
  format: 'vibe',
  targets: [
    { key: 'lead', name: 'lead-agent', role: 'lead', configuredModel: 'old-model' },
    { key: 'worker', name: 'worker-agent', role: 'sub-agent', configuredModel: undefined },
  ],
  discovery: {
    providers: [
      {
        id: 'openrouter',
        name: 'OpenRouter',
        source: 'env',
        sourceLabel: 'OPENROUTER_API_KEY',
        apiBase: 'https://openrouter.ai/api/v1',
        apiKeyEnvVar: 'OPENROUTER_API_KEY',
        openaiCompatible: true,
        models: [
          {
            id: 'anthropic/claude-sonnet-4',
            providerId: 'openrouter',
            source: 'env',
            sourceLabel: 'OPENROUTER_API_KEY',
            contextLength: 200000,
            promptPricePerMillion: 3.0,
            capabilities: ['tools', 'reasoning'],
            apiBase: 'https://openrouter.ai/api/v1',
            apiKeyEnvVar: 'OPENROUTER_API_KEY',
            openaiCompatible: true,
          },
          {
            id: 'google/gemini-2.5-flash',
            providerId: 'openrouter',
            source: 'env',
            sourceLabel: 'OPENROUTER_API_KEY',
            contextLength: 1000000,
            promptPricePerMillion: 0.15,
            capabilities: ['tools', 'vision'],
            apiBase: 'https://openrouter.ai/api/v1',
            apiKeyEnvVar: 'OPENROUTER_API_KEY',
            openaiCompatible: true,
          },
        ],
      },
    ],
    models: [
      {
        id: 'anthropic/claude-sonnet-4',
        providerId: 'openrouter',
        source: 'env',
        sourceLabel: 'OPENROUTER_API_KEY',
        contextLength: 200000,
        promptPricePerMillion: 3.0,
        capabilities: ['tools', 'reasoning'],
        apiBase: 'https://openrouter.ai/api/v1',
        apiKeyEnvVar: 'OPENROUTER_API_KEY',
        openaiCompatible: true,
      },
      {
        id: 'google/gemini-2.5-flash',
        providerId: 'openrouter',
        source: 'env',
        sourceLabel: 'OPENROUTER_API_KEY',
        contextLength: 1000000,
        promptPricePerMillion: 0.15,
        capabilities: ['tools', 'vision'],
        apiBase: 'https://openrouter.ai/api/v1',
        apiKeyEnvVar: 'OPENROUTER_API_KEY',
        openaiCompatible: true,
      },
    ],
    checkedSources: { configPaths: [], envVars: ['OPENROUTER_API_KEY'], localEndpoints: [] },
  },
  suggested: {
    lead: { model: 'anthropic/claude-sonnet-4', providerId: 'openrouter', source: 'adapted' },
    agents: {
      worker: { model: 'google/gemini-2.5-flash', providerId: 'openrouter', source: 'adapted' },
    },
  },
};

function makeSequenceRunner(responses: Array<Record<string, unknown>>): PromptRunner {
  let idx = 0;
  return async () => {
    const next = responses[idx++];
    if (!next) throw new Error(`Unexpected prompt call #${idx}`);
    return next;
  };
}

describe('model-wizard', () => {
  it('renders summary with format, provider badges, and agent statuses', () => {
    const summary = renderWizardSummary(BASE_CONTEXT);
    assert.match(summary, /vibe/);
    assert.match(summary, /OpenRouter/);
    assert.match(summary, /\[env\]/);
    assert.match(summary, /lead-agent/);
    assert.match(summary, /unavailable/);
    assert.match(summary, /worker-agent/);
    assert.match(summary, /unset/);
  });

  it('handles single-agent selection', async () => {
    const singleCtx: WizardContext = {
      ...BASE_CONTEXT,
      targets: [BASE_CONTEXT.targets[0]!],
    };
    const result = await runModelWizard(singleCtx, {
      log: () => {},
      promptRunner: makeSequenceRunner([{ selection: 'model::openrouter::anthropic/claude-sonnet-4' }]),
    });
    assert.equal(result.lead?.model, 'anthropic/claude-sonnet-4');
    assert.equal(result.lead?.providerId, 'openrouter');
  });

  it('supports multi-agent bulk mode (apply one model to all)', async () => {
    const result = await runModelWizard(BASE_CONTEXT, {
      log: () => {},
      promptRunner: makeSequenceRunner([
        { mode: 'all' },
        { selection: 'model::openrouter::google/gemini-2.5-flash' },
      ]),
    });
    assert.equal(result.lead?.model, 'google/gemini-2.5-flash');
    assert.equal(result.agents?.worker?.model, 'google/gemini-2.5-flash');
  });

  it('supports multi-agent per-agent customization, capability filtering, search, custom ID, and keep original', async () => {
    const result = await runModelWizard(BASE_CONTEXT, {
      log: () => {},
      promptRunner: makeSequenceRunner([
        { mode: 'per-agent' },
        // Lead: filter by capability 'vision', then search 'flash', then keep original
        { selection: '__action_filter_cap__' },
        { capability: 'vision' },
        { selection: '__action_search__' },
        { query: 'flash' },
        { selection: '__action_keep_original__' },
        // Worker: enter custom model ID
        { selection: '__action_custom__' },
        { customModel: 'custom/local-model' },
      ]),
    });
    assert.equal(result.lead?.model, 'old-model');
    assert.equal(result.lead?.source, 'original');
    assert.equal(result.agents?.worker?.model, 'custom/local-model');
    assert.equal(result.agents?.worker?.source, 'explicit');
  });

  it('supports auto-remaining mode for sub-agents', async () => {
    const result = await runModelWizard(BASE_CONTEXT, {
      log: () => {},
      promptRunner: makeSequenceRunner([
        { mode: 'auto-remaining' },
        { selection: 'model::openrouter::anthropic/claude-sonnet-4' },
      ]),
    });
    assert.equal(result.lead?.model, 'anthropic/claude-sonnet-4');
    assert.equal(result.agents?.worker?.model, 'google/gemini-2.5-flash');
  });

  it('full-screen TUI supports navigation, search, capability filter, per-agent assignment, and rendering', () => {
    let state = createTuiState(BASE_CONTEXT);
    // Initial render includes split panes and agent assignments
    const frame = renderFullScreenWizard(state, 100, 26);
    assert.match(frame, /OPENGAP MODEL WIZARD/);
    assert.match(frame, /Models \(2\)/);
    assert.match(frame, /Inspector & Agents/);
    assert.match(frame, /\[a\] Confirm/);

    // Filter by capability 'vision' (key '3') -> only gemini-2.5-flash remains
    state = reduceTuiKey(state, '3', {});
    const filteredFrame = renderFullScreenWizard(state, 100, 26);
    assert.match(filteredFrame, /Models \(1\)/);

    // Clear filters (key '0') and search 'sonnet'
    state = reduceTuiKey(state, '0', {});
    state = reduceTuiKey(state, '/', {});
    for (const ch of 'sonnet') {
      state = reduceTuiKey(state, ch, {});
    }
    state = reduceTuiKey(state, undefined, { name: 'return' });
    const searchedFrame = renderFullScreenWizard(state, 100, 26);
    assert.match(searchedFrame, /Models \(1\)/);

    // Cycle mode to per-agent ('m'), assign lead, tab to worker, enter custom model
    state = reduceTuiKey(state, '0', {});
    state = reduceTuiKey(state, 'm', {}); // auto-remaining -> all
    state = reduceTuiKey(state, 'm', {}); // all -> per-agent
    assert.equal(state.mode, 'per-agent');
    state = reduceTuiKey(state, undefined, { name: 'return' }); // assign first model to lead
    state = reduceTuiKey(state, 'r', {}); // cycle reasoning level (low)
    state = reduceTuiKey(state, 'r', {}); // cycle reasoning level (medium)
    state = reduceTuiKey(state, undefined, { name: 'tab' }); // switch to worker
    state = reduceTuiKey(state, 'c', {}); // custom input
    for (const ch of 'custom/tui-model') {
      state = reduceTuiKey(state, ch, {});
    }
    state = reduceTuiKey(state, undefined, { name: 'return' });
    state = reduceTuiKey(state, 'a', {}); // confirm
    assert.equal(state.confirmed, true);

    const overrides = buildOverridesFromTuiState(state);
    assert.equal(overrides.lead?.model, 'anthropic/claude-sonnet-4');
    assert.equal(overrides.lead?.reasoningLevel, 'medium');
    assert.equal(overrides.agents?.worker?.model, 'custom/tui-model');
  });
});
