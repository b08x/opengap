import chalk from 'chalk';
import inquirer from 'inquirer';
import {
  findMatchingModel,
  type AgentModelTarget,
  type ExportModelOverrides,
  type ResolvedModelSelection,
  type WizardContext,
} from './model-adaptation.js';
import type { DiscoveredModel, ModelCapability, ProviderSourceType, ReasoningLevel } from './model-discovery.js';
import { runFullScreenTui } from './model-wizard-tui.js';

export type PromptRunner = (questions: unknown) => Promise<Record<string, unknown>>;

export interface WizardOptions {
  promptRunner?: PromptRunner;
  log?: (line: string) => void;
}

const ACTION_SEARCH = '__action_search__';
const ACTION_FILTER_CAP = '__action_filter_cap__';
const ACTION_CLEAR_FILTERS = '__action_clear_filters__';
const ACTION_CUSTOM = '__action_custom__';
const ACTION_KEEP_ORIGINAL = '__action_keep_original__';

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function stripAnsi(str: string): string {
  return str.replace(ANSI_RE, '');
}

function visibleLength(str: string): number {
  return stripAnsi(str).length;
}

function padVisible(str: string, width: number, align: 'left' | 'right' = 'left'): string {
  const len = visibleLength(str);
  if (len >= width) return str;
  const pad = ' '.repeat(width - len);
  return align === 'right' ? `${pad}${str}` : `${str}${pad}`;
}

interface TableColumn {
  header: string;
  align?: 'left' | 'right';
}

function renderPanel(title: string, bodyLines: string[], minWidth = 64): string[] {
  const maxBody = bodyLines.reduce((max, line) => Math.max(max, visibleLength(line)), 0);
  const titleText = ` ${title} `;
  const innerWidth = Math.max(minWidth, maxBody + 2, visibleLength(titleText) + 4);
  const topDashes = Math.max(0, innerWidth - visibleLength(titleText) - 1);

  const out: string[] = [];
  out.push(
    chalk.dim('╭─') + chalk.bold.cyan(titleText) + chalk.dim('─'.repeat(topDashes) + '╮'),
  );
  for (const line of bodyLines) {
    out.push(chalk.dim('│ ') + padVisible(line, innerWidth - 2) + chalk.dim(' │'));
  }
  out.push(chalk.dim('╰' + '─'.repeat(innerWidth) + '╯'));
  return out;
}

function renderTable(columns: TableColumn[], rows: string[][]): string[] {
  const widths = columns.map((col, idx) => {
    const cellMax = rows.reduce((max, row) => Math.max(max, visibleLength(row[idx] ?? '')), 0);
    return Math.max(visibleLength(col.header), cellMax);
  });

  const border = (left: string, mid: string, right: string) =>
    chalk.dim(left + widths.map(w => '─'.repeat(w + 2)).join(mid) + right);

  const formatRow = (cells: string[], isHeader = false) =>
    chalk.dim('│') +
    cells
      .map((cell, idx) => {
        const padded = padVisible(cell, widths[idx]!, columns[idx]!.align ?? 'left');
        return ` ${isHeader ? chalk.bold.white(padded) : padded} `;
      })
      .join(chalk.dim('│')) +
    chalk.dim('│');

  const out: string[] = [];
  out.push(border('╭', '┬', '╮'));
  out.push(formatRow(columns.map(c => c.header), true));
  out.push(border('├', '┼', '┤'));
  for (const row of rows) {
    out.push(formatRow(row));
  }
  out.push(border('╰', '┴', '╯'));
  return out;
}

function sourceBadge(source: ProviderSourceType): string {
  switch (source) {
    case 'target-config':
      return chalk.green('[target-config]');
    case 'env':
      return chalk.cyan('[env]');
    case 'local':
      return chalk.magenta('[local]');
  }
}

function formatContextWindow(ctx?: number): string {
  if (!ctx) return '';
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(1).replace(/\.0$/, '')}M ctx`;
  if (ctx >= 1_000) return `${Math.round(ctx / 1_000)}k ctx`;
  return `${ctx} ctx`;
}

function formatModelChoiceLabel(model: DiscoveredModel, isSuggested: boolean): string {
  const parts: string[] = [
    `${chalk.bold(model.id)}`,
    chalk.dim(`(${model.providerId})`),
    sourceBadge(model.source),
  ];

  const meta: string[] = [];
  const ctxStr = formatContextWindow(model.contextLength);
  if (ctxStr) meta.push(ctxStr);
  if (model.promptPricePerMillion !== undefined) {
    meta.push(`$${model.promptPricePerMillion.toFixed(2)}/M`);
  }
  if (model.capabilities && model.capabilities.length > 0) {
    meta.push(`[${model.capabilities.join(', ')}]`);
  }
  if (meta.length > 0) {
    parts.push(chalk.dim(meta.join(' · ')));
  }
  if (isSuggested) {
    parts.push(chalk.yellow('★ recommended'));
  }
  return parts.join(' ');
}

export function renderWizardSummary(context: WizardContext): string {
  const lines: string[] = [''];
  const providerCount = context.discovery.providers.length;
  const modelCount = context.discovery.models.length;
  const agentCount = context.targets.length;
  const needingAdaptation = context.targets.filter(
    t => !t.configuredModel || !findMatchingModel(t.configuredModel, context.discovery.models),
  ).length;

  // 1. Header Panel (Rich Panel pattern)
  const headerBody = [
    `${chalk.bold('Target format:')} ${chalk.cyan(context.format)}   ${chalk.dim('│')}   ${chalk.bold('Discovered:')} ${providerCount} provider(s), ${modelCount} model(s)`,
    `${chalk.bold('Agents:')}        ${agentCount} total (${needingAdaptation > 0 ? chalk.yellow(`${needingAdaptation} need adaptation`) : chalk.green('all available')})`,
  ];
  lines.push(...renderPanel('Model Adaptation Wizard', headerBody));

  // 2. Discovered Providers Table (Rich Table pattern)
  lines.push('');
  lines.push(chalk.bold('  Discovered Providers'));
  if (context.discovery.providers.length === 0) {
    lines.push(chalk.red('  (none)'));
  } else {
    const providerRows = context.discovery.providers.map(p => [
      chalk.bold(p.name),
      sourceBadge(p.source),
      chalk.white(String(p.models.length)),
      chalk.dim(p.sourceLabel),
    ]);
    lines.push(
      ...renderTable(
        [
          { header: 'Provider', align: 'left' },
          { header: 'Source', align: 'left' },
          { header: 'Models', align: 'right' },
          { header: 'Origin', align: 'left' },
        ],
        providerRows,
      ).map(l => `  ${l}`),
    );
  }

  // 3. Agents Tree + Aligned Status Columns (Rich Tree pattern)
  lines.push('');
  lines.push(chalk.bold('  Agent Model Mapping'));
  const lead = context.targets.find(t => t.role === 'lead') ?? context.targets[0];
  const subs = context.targets.filter(t => t !== lead);

  const orderedTargets = lead ? [lead, ...subs] : context.targets;
  const treeLabels = orderedTargets.map((target, idx) => {
    if (target === lead) {
      return `${chalk.blue('◆')} ${chalk.bold(target.name)} ${chalk.blue('[lead]')}`;
    }
    const isLast = idx === orderedTargets.length - 1;
    const branch = chalk.dim(isLast ? '└─ ' : '├─ ');
    return `${branch}${chalk.bold(target.name)}`;
  });

  const maxLabelW = treeLabels.reduce((m, l) => Math.max(m, visibleLength(l)), 20);
  const modelLabels = orderedTargets.map(t => t.configuredModel ?? chalk.dim('(none)'));
  const maxModelW = modelLabels.reduce((m, l) => Math.max(m, visibleLength(l)), 14);

  orderedTargets.forEach((target, idx) => {
    const matched = findMatchingModel(target.configuredModel, context.discovery.models);
    const statusBadge = !target.configuredModel
      ? chalk.yellow('○ unset')
      : matched
        ? chalk.green('● available')
        : chalk.red('✕ unavailable');

    const suggested =
      target.role === 'lead' ? context.suggested.lead?.model : context.suggested.agents?.[target.key]?.model;
    const suggestionHint =
      (!target.configuredModel || !matched) && suggested
        ? chalk.dim(` → ${chalk.cyan(suggested)}`)
        : '';

    const labelCol = padVisible(treeLabels[idx]!, maxLabelW + 2);
    const modelCol = padVisible(modelLabels[idx]!, maxModelW + 2);
    lines.push(`  ${labelCol}${modelCol}${statusBadge}${suggestionHint}`);
  });

  lines.push('');
  return lines.join('\n');
}

async function promptForTargetModel(
  target: AgentModelTarget,
  context: WizardContext,
  suggestedSelection: ResolvedModelSelection | undefined,
  promptRunner: PromptRunner,
): Promise<ResolvedModelSelection> {
  let searchQuery = '';
  let capabilityFilter: ModelCapability | '' = '';

  while (true) {
    let filtered = context.discovery.models;
    if (capabilityFilter) {
      filtered = filtered.filter(m => m.capabilities?.includes(capabilityFilter as ModelCapability));
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(
        m =>
          m.id.toLowerCase().includes(q) ||
          m.providerId.toLowerCase().includes(q) ||
          (m.name && m.name.toLowerCase().includes(q)),
      );
    }

    const choices: Array<{ name: string; value: string } | InstanceType<typeof inquirer.Separator>> = [];

    if (target.configuredModel) {
      choices.push({
        name: chalk.yellow(`Keep original model: ${target.configuredModel}`),
        value: ACTION_KEEP_ORIGINAL,
      });
    }

    choices.push({
      name: chalk.cyan('Search / filter models by text...'),
      value: ACTION_SEARCH,
    });
    choices.push({
      name: chalk.cyan('Filter by capability (tools, reasoning, vision, structured_outputs)...'),
      value: ACTION_FILTER_CAP,
    });
    if (searchQuery || capabilityFilter) {
      choices.push({
        name: chalk.dim(`Clear active filters (search="${searchQuery}", cap="${capabilityFilter || 'any'}")`),
        value: ACTION_CLEAR_FILTERS,
      });
    }
    choices.push({
      name: chalk.magenta('Enter custom model ID...'),
      value: ACTION_CUSTOM,
    });
    choices.push(new inquirer.Separator('── Available Models ──'));

    const displayModels = filtered.slice(0, 40);
    for (const model of displayModels) {
      const isSuggested = suggestedSelection?.model === model.id;
      choices.push({
        name: formatModelChoiceLabel(model, isSuggested),
        value: `model::${model.providerId}::${model.id}`,
      });
    }

    if (displayModels.length === 0) {
      choices.push(new inquirer.Separator('  (No models match the current filter)'));
    }

    const filterSuffix = [
      searchQuery ? `search="${searchQuery}"` : '',
      capabilityFilter ? `cap=${capabilityFilter}` : '',
    ]
      .filter(Boolean)
      .join(', ');

    const message = `Select model for ${target.role} "${target.name}"${filterSuffix ? ` [${filterSuffix}]` : ''}:`;
    const answer = await promptRunner([
      {
        type: 'list',
        name: 'selection',
        message,
        pageSize: 15,
        choices,
      },
    ]);

    const choice = String(answer.selection ?? '');

    if (choice === ACTION_KEEP_ORIGINAL && target.configuredModel) {
      return {
        model: target.configuredModel,
        source: 'original',
      };
    }

    if (choice === ACTION_SEARCH) {
      const qAns = await promptRunner([
        {
          type: 'input',
          name: 'query',
          message: 'Filter models (name, ID, or provider):',
          default: searchQuery,
        },
      ]);
      searchQuery = String(qAns.query ?? '').trim();
      continue;
    }

    if (choice === ACTION_FILTER_CAP) {
      const cAns = await promptRunner([
        {
          type: 'list',
          name: 'capability',
          message: 'Select required capability:',
          choices: [
            { name: 'Any capability', value: '' },
            { name: 'tools', value: 'tools' },
            { name: 'reasoning', value: 'reasoning' },
            { name: 'vision', value: 'vision' },
            { name: 'structured_outputs', value: 'structured_outputs' },
          ],
        },
      ]);
      capabilityFilter = String(cAns.capability ?? '') as ModelCapability | '';
      continue;
    }

    if (choice === ACTION_CLEAR_FILTERS) {
      searchQuery = '';
      capabilityFilter = '';
      continue;
    }

    if (choice === ACTION_CUSTOM) {
      const customAns = await promptRunner([
        {
          type: 'input',
          name: 'customModel',
          message: `Enter custom model ID for ${target.name}:`,
          validate: (val: string) => (val && val.trim().length > 0 ? true : 'Model ID cannot be empty'),
        },
      ]);
      return {
        model: String(customAns.customModel ?? '').trim(),
        source: 'explicit',
      };
    }

    if (choice.startsWith('model::')) {
      const parts = choice.split('::');
      const providerId = parts[1];
      const modelId = parts.slice(2).join('::');
      const matched = context.discovery.models.find(m => m.providerId === providerId && m.id === modelId);
      if (matched) {
        let reasoningLevel = matched.defaultReasoningLevel;
        if (matched.reasoningLevels && matched.reasoningLevels.length > 0) {
          const rAns = await promptRunner([
            {
              type: 'list',
              name: 'reasoningLevel',
              message: `Select reasoning level for "${matched.id}":`,
              default: matched.defaultReasoningLevel ?? '',
              choices: [
                ...matched.reasoningLevels.map(lvl => ({ name: lvl, value: lvl })),
                { name: 'default (unset)', value: '' },
              ],
            },
          ]);
          const chosen = String(rAns.reasoningLevel ?? '');
          reasoningLevel = chosen ? (chosen as ReasoningLevel) : undefined;
        }
        return {
          model: matched.id,
          providerId: matched.providerId,
          apiBase: matched.apiBase,
          apiKeyEnvVar: matched.apiKeyEnvVar,
          openaiCompatible: matched.openaiCompatible,
          reasoningLevel,
          source: matched.id === target.configuredModel ? 'original' : 'adapted',
        };
      }
      return { model: modelId, providerId, source: 'adapted' };
    }
  }
}

/**
 * Interactive `inquirer` + `chalk` wizard for choosing models during `opengap export`.
 */
export async function runModelWizard(
  context: WizardContext,
  options: WizardOptions = {},
): Promise<ExportModelOverrides> {
  if (!options.promptRunner && process.stdin.isTTY && process.stdout.isTTY && typeof process.stdin.setRawMode === 'function') {
    return runFullScreenTui(context);
  }

  const promptRunner: PromptRunner =
    options.promptRunner ?? (questions => inquirer.prompt(questions as Parameters<typeof inquirer.prompt>[0]));
  const log = options.log ?? console.log;

  log(renderWizardSummary(context));

  const leadTarget = context.targets.find(t => t.role === 'lead') ?? context.targets[0]!;
  const subTargets = context.targets.filter(t => t.role === 'sub-agent');

  if (subTargets.length === 0) {
    const leadSelection = await promptForTargetModel(leadTarget, context, context.suggested.lead, promptRunner);
    return { lead: leadSelection };
  }

  const modeAnswer = await promptRunner([
    {
      type: 'list',
      name: 'mode',
      message: `This export includes ${subTargets.length} sub-agent(s). How would you like to assign models?`,
      choices: [
        { name: 'Apply one model to all agents (lead + sub-agents)', value: 'all' },
        { name: 'Customize model per agent', value: 'per-agent' },
        { name: 'Choose lead model and auto-adapt remaining sub-agents', value: 'auto-remaining' },
      ],
    },
  ]);

  const mode = String(modeAnswer.mode ?? 'all');

  if (mode === 'all') {
    const shared = await promptForTargetModel(leadTarget, context, context.suggested.lead, promptRunner);
    const agents: Record<string, ResolvedModelSelection> = {};
    for (const sub of subTargets) {
      agents[sub.key] = { ...shared };
    }
    return { lead: shared, agents };
  }

  if (mode === 'auto-remaining') {
    const leadSelection = await promptForTargetModel(leadTarget, context, context.suggested.lead, promptRunner);
    return {
      lead: leadSelection,
      agents: context.suggested.agents ? { ...context.suggested.agents } : {},
    };
  }

  // per-agent
  const leadSelection = await promptForTargetModel(leadTarget, context, context.suggested.lead, promptRunner);
  const agents: Record<string, ResolvedModelSelection> = {};
  for (const sub of subTargets) {
    agents[sub.key] = await promptForTargetModel(sub, context, context.suggested.agents?.[sub.key], promptRunner);
  }
  return { lead: leadSelection, agents };
}
