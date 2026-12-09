import chalk from 'chalk';
import { emitKeypressEvents } from 'node:readline';
import {
  findMatchingModel,
  type AgentModelTarget,
  type ExportModelOverrides,
  type ResolvedModelSelection,
  type WizardContext,
} from './model-adaptation.js';
import type { DiscoveredModel, ModelCapability, ProviderSourceType, ReasoningLevel } from './model-discovery.js';

export type AssignmentMode = 'all' | 'per-agent' | 'auto-remaining';

export interface TuiState {
  context: WizardContext;
  mode: AssignmentMode;
  activeAgentIdx: number;
  assignments: Record<string, ResolvedModelSelection>;
  cursorIdx: number;
  scrollOffset: number;
  searchActive: boolean;
  searchQuery: string;
  capabilityFilter: ModelCapability | null;
  customInputActive: boolean;
  customInputText: string;
  confirmed: boolean;
  cancelled: boolean;
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;

export function stripAnsi(str: string): string {
  return str.replace(ANSI_RE, '');
}

export function visibleLength(str: string): number {
  return stripAnsi(str).length;
}

export function padVisible(str: string, width: number, align: 'left' | 'right' = 'left'): string {
  const len = visibleLength(str);
  if (len >= width) return str;
  const pad = ' '.repeat(width - len);
  return align === 'right' ? `${pad}${str}` : `${str}${pad}`;
}

export function truncateVisible(str: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (visibleLength(str) <= maxWidth) return str;
  // Strip ANSI for safe truncation when overflowing narrow panes
  const plain = stripAnsi(str);
  if (maxWidth <= 1) return plain.slice(0, maxWidth);
  return plain.slice(0, maxWidth - 1) + '…';
}

function sourceBadge(source: ProviderSourceType): string {
  switch (source) {
    case 'target-config':
      return chalk.green('[cfg]');
    case 'env':
      return chalk.cyan('[env]');
    case 'local':
      return chalk.magenta('[loc]');
  }
}

function formatContextWindow(ctx?: number): string {
  if (!ctx) return '   -';
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (ctx >= 1_000) return `${Math.round(ctx / 1_000)}k`;
  return `${ctx}`;
}

function formatPrice(price?: number): string {
  if (price === undefined) return '     -';
  return `$${price.toFixed(2)}`;
}

export function createTuiState(context: WizardContext): TuiState {
  const assignments: Record<string, ResolvedModelSelection> = {};
  for (const target of context.targets) {
    const sug =
      target.role === 'lead'
        ? context.suggested.lead
        : context.suggested.agents?.[target.key];
    if (sug) {
      assignments[target.key] = { ...sug };
    } else if (target.configuredModel) {
      assignments[target.key] = { model: target.configuredModel, source: 'original' };
    }
  }

  return {
    context,
    mode: context.targets.length > 1 ? 'auto-remaining' : 'all',
    activeAgentIdx: 0,
    assignments,
    cursorIdx: 0,
    scrollOffset: 0,
    searchActive: false,
    searchQuery: '',
    capabilityFilter: null,
    customInputActive: false,
    customInputText: '',
    confirmed: false,
    cancelled: false,
  };
}

export function getFilteredModels(state: TuiState): DiscoveredModel[] {
  let list = state.context.discovery.models;
  if (state.capabilityFilter) {
    list = list.filter(m => m.capabilities?.includes(state.capabilityFilter!));
  }
  if (state.searchQuery.trim()) {
    const q = state.searchQuery.trim().toLowerCase();
    list = list.filter(
      m =>
        m.id.toLowerCase().includes(q) ||
        m.providerId.toLowerCase().includes(q) ||
        (m.name && m.name.toLowerCase().includes(q)),
    );
  }
  return list;
}

function toSelection(model: DiscoveredModel, target?: AgentModelTarget): ResolvedModelSelection {
  return {
    model: model.id,
    providerId: model.providerId,
    apiBase: model.apiBase,
    apiKeyEnvVar: model.apiKeyEnvVar,
    openaiCompatible: model.openaiCompatible,
    reasoningLevel: model.defaultReasoningLevel,
    source: target?.configuredModel === model.id ? 'original' : 'adapted',
  };
}

function applySelectionToTarget(state: TuiState, selection: ResolvedModelSelection): void {
  if (state.mode === 'all') {
    for (const target of state.context.targets) {
      state.assignments[target.key] = { ...selection };
    }
    return;
  }
  const active = state.context.targets[state.activeAgentIdx];
  if (active) {
    state.assignments[active.key] = { ...selection };
  }
}

export interface KeyEventLike {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

export function reduceTuiKey(state: TuiState, str: string | undefined, key: KeyEventLike, listHeight = 14): TuiState {
  if (key.ctrl && key.name === 'c') {
    state.cancelled = true;
    return state;
  }

  // Handle text input modes (search or custom model ID)
  if (state.searchActive) {
    if (key.name === 'return' || key.name === 'enter') {
      state.searchActive = false;
      return state;
    }
    if (key.name === 'escape') {
      state.searchActive = false;
      state.searchQuery = '';
      state.cursorIdx = 0;
      state.scrollOffset = 0;
      return state;
    }
    if (key.name === 'backspace') {
      state.searchQuery = state.searchQuery.slice(0, -1);
      state.cursorIdx = 0;
      state.scrollOffset = 0;
      return state;
    }
    if (str && !key.ctrl && !key.meta && str.length === 1 && str >= ' ') {
      state.searchQuery += str;
      state.cursorIdx = 0;
      state.scrollOffset = 0;
    }
    return state;
  }

  if (state.customInputActive) {
    if (key.name === 'return' || key.name === 'enter') {
      const trimmed = state.customInputText.trim();
      if (trimmed) {
        applySelectionToTarget(state, { model: trimmed, source: 'explicit' });
      }
      state.customInputActive = false;
      state.customInputText = '';
      return state;
    }
    if (key.name === 'escape') {
      state.customInputActive = false;
      state.customInputText = '';
      return state;
    }
    if (key.name === 'backspace') {
      state.customInputText = state.customInputText.slice(0, -1);
      return state;
    }
    if (str && !key.ctrl && !key.meta && str.length === 1 && str >= ' ') {
      state.customInputText += str;
    }
    return state;
  }

  const filtered = getFilteredModels(state);
  const maxIdx = Math.max(0, filtered.length - 1);

  if (key.name === 'up' || str === 'k') {
    state.cursorIdx = Math.max(0, state.cursorIdx - 1);
    if (state.cursorIdx < state.scrollOffset) {
      state.scrollOffset = state.cursorIdx;
    }
    return state;
  }

  if (key.name === 'down' || str === 'j') {
    state.cursorIdx = Math.min(maxIdx, state.cursorIdx + 1);
    if (state.cursorIdx >= state.scrollOffset + listHeight) {
      state.scrollOffset = state.cursorIdx - listHeight + 1;
    }
    return state;
  }

  if (key.name === 'pageup') {
    state.cursorIdx = Math.max(0, state.cursorIdx - 10);
    state.scrollOffset = Math.max(0, state.scrollOffset - 10);
    return state;
  }

  if (key.name === 'pagedown') {
    state.cursorIdx = Math.min(maxIdx, state.cursorIdx + 10);
    if (state.cursorIdx >= state.scrollOffset + listHeight) {
      state.scrollOffset = Math.max(0, state.cursorIdx - listHeight + 1);
    }
    return state;
  }

  if (str === '/') {
    state.searchActive = true;
    return state;
  }

  const capMap: Record<string, ModelCapability> = {
    '1': 'tools',
    '2': 'reasoning',
    '3': 'vision',
    '4': 'structured_outputs',
  };
  if (str && capMap[str]) {
    state.capabilityFilter = state.capabilityFilter === capMap[str] ? null : capMap[str]!;
    state.cursorIdx = 0;
    state.scrollOffset = 0;
    return state;
  }

  if (str === '0' || str === 'x') {
    state.capabilityFilter = null;
    state.searchQuery = '';
    state.cursorIdx = 0;
    state.scrollOffset = 0;
    return state;
  }

  if (key.name === 'tab') {
    if (state.context.targets.length > 1) {
      state.activeAgentIdx = (state.activeAgentIdx + 1) % state.context.targets.length;
    }
    return state;
  }

  if (str === 'm') {
    if (state.context.targets.length > 1) {
      const order: AssignmentMode[] = ['all', 'per-agent', 'auto-remaining'];
      const next = order[(order.indexOf(state.mode) + 1) % order.length]!;
      state.mode = next;
      if (next !== 'per-agent') {
        state.activeAgentIdx = 0;
      }
    }
    return state;
  }

  if (key.name === 'return' || key.name === 'enter' || str === ' ') {
    const selected = filtered[state.cursorIdx];
    if (selected) {
      const target = state.context.targets[state.activeAgentIdx];
      applySelectionToTarget(state, toSelection(selected, target));
    }
    return state;
  }

  if (str === 'o') {
    const active = state.context.targets[state.activeAgentIdx];
    if (active?.configuredModel) {
      applySelectionToTarget(state, { model: active.configuredModel, source: 'original' });
    }
    return state;
  }

  if (str === 'r') {
    const active = state.context.targets[state.activeAgentIdx];
    const currentSel = active ? state.assignments[active.key] : undefined;
    const hovered = filtered[state.cursorIdx];
    const matchedModel =
      state.context.discovery.models.find(m => m.id === currentSel?.model) ?? hovered;
    const levels: Array<ReasoningLevel | undefined> = [
      ...(matchedModel?.reasoningLevels ?? (['low', 'medium', 'high'] as ReasoningLevel[])),
      undefined,
    ];
    const currentIdx = levels.indexOf(currentSel?.reasoningLevel);
    const nextLevel = levels[(currentIdx + 1) % levels.length];
    const baseSel: ResolvedModelSelection = currentSel ?? (hovered ? toSelection(hovered, active) : { model: '' });
    if (baseSel.model) {
      applySelectionToTarget(state, { ...baseSel, reasoningLevel: nextLevel });
    }
    return state;
  }

  if (str === 'c') {
    state.customInputActive = true;
    state.customInputText = '';
    return state;
  }

  if (str === 'a' || (key.ctrl && key.name === 's')) {
    state.confirmed = true;
    return state;
  }

  if (str === 'q' || key.name === 'escape') {
    state.cancelled = true;
    return state;
  }

  return state;
}

export function buildOverridesFromTuiState(state: TuiState): ExportModelOverrides {
  const leadTarget = state.context.targets.find(t => t.role === 'lead') ?? state.context.targets[0];
  const lead = leadTarget ? state.assignments[leadTarget.key] : undefined;
  const subTargets = state.context.targets.filter(t => t.role === 'sub-agent');

  if (subTargets.length === 0) {
    return { lead };
  }

  const agents: Record<string, ResolvedModelSelection> = {};
  for (const sub of subTargets) {
    if (state.mode === 'all' && lead) {
      agents[sub.key] = { ...lead };
    } else if (state.mode === 'auto-remaining') {
      const suggested = state.context.suggested.agents?.[sub.key];
      if (suggested) agents[sub.key] = { ...suggested };
    } else if (state.assignments[sub.key]) {
      agents[sub.key] = { ...state.assignments[sub.key]! };
    }
  }

  return { lead, agents };
}

function renderCapPill(label: string, keyNum: string, active: boolean): string {
  return active
    ? chalk.bgCyan.black.bold(` ${keyNum}:${label} ✓ `)
    : chalk.dim(`[${keyNum}:${label}]`);
}

/**
 * Render a full-screen, split-pane Rich-style TUI frame.
 */
export function renderFullScreenWizard(state: TuiState, cols = 110, rows = 30): string {
  const width = Math.max(76, cols);
  const height = Math.max(20, rows);
  const filtered = getFilteredModels(state);

  const leftWidth = Math.max(46, Math.floor(width * 0.62));
  const rightWidth = width - leftWidth - 1;
  const bodyRows = Math.max(8, height - 8);

  const lines: string[] = [];

  // 1. Top Header Bar
  const modeLabel =
    state.mode === 'all'
      ? 'Apply One to All'
      : state.mode === 'per-agent'
        ? 'Per-Agent Custom'
        : 'Lead + Auto Sub-agents';
  const headerLeft = `${chalk.bold.cyan(' OPENGAP MODEL WIZARD ')} ${chalk.dim('│')} Format: ${chalk.bold.white(state.context.format)} ${chalk.dim('│')} Mode: ${chalk.yellow(modeLabel)}`;
  const headerRight = chalk.dim(`${filtered.length}/${state.context.discovery.models.length} models`);
  const gap = Math.max(1, width - visibleLength(headerLeft) - visibleLength(headerRight));
  lines.push(headerLeft + ' '.repeat(gap) + headerRight);

  // 2. Filter & Search Bar
  const searchPart = state.searchActive
    ? chalk.bgWhite.black(` / ${state.searchQuery}_ `)
    : state.searchQuery
      ? chalk.cyan(` / "${state.searchQuery}" `)
      : chalk.dim(' [/] Search ');
  const pills = [
    renderCapPill('tools', '1', state.capabilityFilter === 'tools'),
    renderCapPill('reasoning', '2', state.capabilityFilter === 'reasoning'),
    renderCapPill('vision', '3', state.capabilityFilter === 'vision'),
    renderCapPill('json', '4', state.capabilityFilter === 'structured_outputs'),
  ].join(' ');
  lines.push(`${searchPart}  ${pills}`);

  // 3. Split-pane Top Borders
  const leftTitle = ` Models (${filtered.length}) `;
  const rightTitle = ` Inspector & Agents `;
  const leftTop =
    chalk.cyan('╭─') +
    chalk.bold.cyan(leftTitle) +
    chalk.cyan('─'.repeat(Math.max(0, leftWidth - visibleLength(leftTitle) - 3)) + '╮');
  const rightTop =
    chalk.dim('╭─') +
    chalk.bold.white(rightTitle) +
    chalk.dim('─'.repeat(Math.max(0, rightWidth - visibleLength(rightTitle) - 3)) + '╮');
  lines.push(`${leftTop} ${rightTop}`);

  // Build Left Pane Rows (Model List)
  const leftInnerW = leftWidth - 4;
  const leftRows: string[] = [];
  const listHeader = padVisible(
    `${chalk.bold.dim('  Model')} ${' '.repeat(Math.max(1, leftInnerW - 33))}${chalk.bold.dim('Ctx   Price   Src')}`,
    leftInnerW,
  );
  leftRows.push(truncateVisible(listHeader, leftInnerW));
  leftRows.push(chalk.dim('─'.repeat(leftInnerW)));

  const listViewport = bodyRows - 2;
  const visibleSlice = filtered.slice(state.scrollOffset, state.scrollOffset + listViewport);
  const activeTarget = state.context.targets[state.activeAgentIdx];
  const suggestedForActive =
    activeTarget?.role === 'lead'
      ? state.context.suggested.lead?.model
      : activeTarget
        ? state.context.suggested.agents?.[activeTarget.key]?.model
        : undefined;

  for (let i = 0; i < visibleSlice.length; i++) {
    const model = visibleSlice[i]!;
    const globalIdx = state.scrollOffset + i;
    const isCursor = globalIdx === state.cursorIdx;
    const isSuggested = suggestedForActive === model.id;

    const pointer = isCursor ? chalk.cyan('▸') : ' ';
    const star = isSuggested ? chalk.yellow('★') : ' ';
    const ctxStr = padVisible(formatContextWindow(model.contextLength), 4, 'right');
    const priceStr = padVisible(formatPrice(model.promptPricePerMillion), 6, 'right');
    const srcStr = sourceBadge(model.source);

    const nameMax = Math.max(12, leftInnerW - 22);
    const idLabel = truncateVisible(`${model.id}`, nameMax);
    const leftText = padVisible(`${pointer}${star} ${isCursor ? chalk.bold.white(idLabel) : idLabel}`, nameMax + 3);
    const rowStr = `${leftText} ${chalk.dim(ctxStr)} ${chalk.dim(priceStr)} ${srcStr}`;
    const paddedRow = padVisible(truncateVisible(rowStr, leftInnerW), leftInnerW);
    leftRows.push(isCursor ? chalk.bgBlue.white(paddedRow) : paddedRow);
  }

  if (visibleSlice.length === 0) {
    leftRows.push(padVisible(chalk.yellow('  No models match the active filter. Press [0] to clear.'), leftInnerW));
  }

  while (leftRows.length < bodyRows) {
    leftRows.push(' '.repeat(leftInnerW));
  }

  // Build Right Pane Rows (Highlighted Model Details + Agent Assignments)
  const rightInnerW = rightWidth - 4;
  const rightRows: string[] = [];
  const hovered = filtered[state.cursorIdx];

  if (hovered) {
    rightRows.push(truncateVisible(chalk.bold.cyan(hovered.id), rightInnerW));
    rightRows.push(truncateVisible(`${chalk.dim('Provider:')} ${hovered.providerId} ${sourceBadge(hovered.source)}`, rightInnerW));
    rightRows.push(truncateVisible(`${chalk.dim('Origin:')}   ${hovered.sourceLabel}`, rightInnerW));
    rightRows.push(
      truncateVisible(
        `${chalk.dim('Context:')}  ${formatContextWindow(hovered.contextLength)}   ${chalk.dim('Price:')} ${formatPrice(hovered.promptPricePerMillion)}/M`,
        rightInnerW,
      ),
    );
    const caps = hovered.capabilities?.length ? hovered.capabilities.join(', ') : 'standard';
    rightRows.push(truncateVisible(`${chalk.dim('Caps:')}     ${caps}`, rightInnerW));
    if (hovered.reasoningLevels?.length) {
      rightRows.push(truncateVisible(`${chalk.dim('Reason:')}   ${hovered.reasoningLevels.join(' | ')}`, rightInnerW));
    }
  } else {
    rightRows.push(chalk.dim('No model highlighted'));
  }

  rightRows.push(chalk.dim('─'.repeat(rightInnerW)));
  rightRows.push(chalk.bold('Agents Assignment'));

  for (let i = 0; i < state.context.targets.length && rightRows.length < bodyRows; i++) {
    const t = state.context.targets[i]!;
    const isActive = state.mode === 'per-agent' ? i === state.activeAgentIdx : t.role === 'lead' && i === 0;
    const assignedSel =
      state.mode === 'all'
        ? state.assignments[state.context.targets[0]!.key]
        : state.mode === 'auto-remaining' && t.role === 'sub-agent'
          ? state.context.suggested.agents?.[t.key] ?? state.assignments[t.key]
          : state.assignments[t.key];

    const matched = findMatchingModel(t.configuredModel, state.context.discovery.models);
    const icon = !t.configuredModel ? chalk.yellow('○') : matched ? chalk.green('●') : chalk.red('✕');
    const prefix = isActive ? chalk.cyan('▸') : ' ';
    const reasonTag = assignedSel?.reasoningLevel ? chalk.magenta(` [${assignedSel.reasoningLevel}]`) : '';
    const line = `${prefix}${icon} ${chalk.bold(t.name)} → ${chalk.cyan(assignedSel?.model ?? '(none)')}${reasonTag}`;
    rightRows.push(truncateVisible(line, rightInnerW));
  }

  while (rightRows.length < bodyRows) {
    rightRows.push(' '.repeat(rightInnerW));
  }

  // Merge Left & Right Panes
  for (let r = 0; r < bodyRows; r++) {
    const l = chalk.cyan('│ ') + padVisible(leftRows[r]!, leftInnerW) + chalk.cyan(' │');
    const rg = chalk.dim('│ ') + padVisible(rightRows[r]!, rightInnerW) + chalk.dim(' │');
    lines.push(`${l} ${rg}`);
  }

  // Bottom Borders
  lines.push(
    chalk.cyan('╰' + '─'.repeat(Math.max(0, leftWidth - 2)) + '╯') +
      ' ' +
      chalk.dim('╰' + '─'.repeat(Math.max(0, rightWidth - 2)) + '╯'),
  );

  // Custom Input Prompt or Keybinding Footer
  if (state.customInputActive) {
    lines.push(chalk.bgMagenta.white.bold(` Custom model ID for ${activeTarget?.name ?? 'agent'}: ${state.customInputText}_ `) + chalk.dim('  [Enter] Apply  [Esc] Cancel'));
  } else {
    lines.push(
      chalk.dim('[↑/↓] Move  [/] Search  [1-4] Cap  [0] Clear  [Enter] Assign  [r] Reason  [m] Mode  [Tab] Agent  [o] Keep  [c] Custom  ') +
        chalk.bold.green('[a] Confirm') +
        chalk.dim('  [q] Quit'),
    );
  }

  return lines.join('\n');
}

/**
 * Run a full-screen alternate-buffer TUI for model selection.
 */
export async function runFullScreenTui(context: WizardContext): Promise<ExportModelOverrides> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    let state = createTuiState(context);

    const draw = () => {
      const cols = stdout.columns || 110;
      const rows = stdout.rows || 30;
      const frame = renderFullScreenWizard(state, cols, rows);
      stdout.write('\x1b[H\x1b[2J' + frame);
    };

    const cleanup = () => {
      stdin.removeListener('keypress', onKeypress);
      stdout.removeListener('resize', draw);
      if (stdin.isTTY && stdin.setRawMode) {
        stdin.setRawMode(false);
      }
      stdin.pause();
      stdout.write('\x1b[?25h\x1b[?1049l');
    };

    const onKeypress = (str: string | undefined, key: KeyEventLike) => {
      const rows = stdout.rows || 30;
      const listHeight = Math.max(6, rows - 10);
      state = reduceTuiKey(state, str, key ?? {}, listHeight);

      if (state.cancelled) {
        cleanup();
        reject(new Error('Model selection cancelled by user.'));
        return;
      }

      if (state.confirmed) {
        const result = buildOverridesFromTuiState(state);
        cleanup();
        resolve(result);
        return;
      }

      draw();
    };

    emitKeypressEvents(stdin);
    if (stdin.isTTY && stdin.setRawMode) {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdout.write('\x1b[?1049h\x1b[?25l');
    stdout.on('resize', draw);
    stdin.on('keypress', onKeypress);
    draw();
  });
}
