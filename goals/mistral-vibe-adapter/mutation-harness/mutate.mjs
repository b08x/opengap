#!/usr/bin/env node
/**
 * Throwaway mutation harness for the OpenGAP "mistral-vibe-adapter" story
 * (Phase 4 hardener gate). NOT part of the repository - runs from the story's
 * untracked goals/ directory, executes inside the project devcontainer.
 *
 * Operators (AST-less source transforms on compiled dist story files):
 *   O1  === <-> !==
 *   O2  > <-> >=, < <-> <=
 *   O3  && -> ||
 *   O4  numeric literal boundary +1 (hex and decimal, code state only)
 *   O5  true <-> false (code state only)
 *   O6  guard-call statement deletion (assertSafeVibeName, validateVibeBundle,
 *       cleanupVibeWorkspace, reportVibeLaunch, requireSubagentSchema,
 *       mkdirSync, rmSync, cpSync - whole-line statements only)
 *   O7  curated string-literal sample mutations (serializer/value-format targets)
 *
 * Each mutant: apply to the real worktree dist file, run the node --test suite
 * (same test files `npm test` runs), restore the file. Killed = exit non-zero.
 * Mutants that produce a SyntaxError are marked 'syntax' and excluded from
 * the scored set (harness artifacts, not semantic mutants).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const WORK = process.env.MUTATE_CWD ?? '/workspaces/hardener';
const RESULTS = '/tmp/vibe-mutate/results.jsonl';
const DRY = process.argv.includes('--dry');

const TEST_FILES = [
  'dist/adapters/vibe.test.js',
  'dist/adapters/vibe.hardening.test.js',
  'dist/adapters/codex.test.js',
  'dist/adapters/cursor.test.js',
  'dist/adapters/mcp-servers.test.js',
];

// Story files under mutation + line ranges (1-based, inclusive).
const TARGETS = [
  { file: 'dist/utils/toml.js',       ranges: [[1, 372]] },
  { file: 'dist/adapters/vibe.js',   ranges: [[1, 335]] },
  { file: 'dist/runners/vibe.js',    ranges: [[1, 250]] },
  { file: 'dist/commands/import.js', ranges: [[454, 701]] },
  { file: 'dist/runners/git.js',      ranges: [[98, 100], [135, 192]] },
];

const GUARD_NAMES = new Set([
  'assertSafeVibeName', 'validateVibeBundle', 'cleanupVibeWorkspace',
  'reportVibeLaunch', 'requireSubagentSchema', 'mkdirSync', 'rmSync', 'cpSync',
]);

// Quote/regex/comment-aware scanner: mask[i] === true -> line[i] is code state
function codeMask(line) {
  const n = line.length;
  const mask = new Array(n).fill(false);
  let i = 0;
  let state = 'code';
  let inClass = false;
  let prev = '';
  while (i < n) {
    const ch = line[i];
    if (state === 'code') {
      if (ch === '/' && line[i + 1] === '/') break;
      if (ch === "'") { state = 'sq'; i++; continue; }
      if (ch === '"') { state = 'dq'; i++; continue; }
      if (ch === '`') { state = 'tpl'; i++; continue; }
      if (ch === '/' && !/[A-Za-z0-9_$)\]'"`]/.test(prev)) {
        state = 'regex'; inClass = false; i++; continue;
      }
      mask[i] = true; prev = ch; i++; continue;
    }
    if (state === 'regex') {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '[') { inClass = true; i++; continue; }
      if (ch === ']') { inClass = false; i++; continue; }
      if (ch === '/' && !inClass) { state = 'code'; prev = '/'; i++; continue; }
      i++; continue;
    }
    if (ch === '\\') { i += 2; continue; }
    if ((state === 'sq' && ch === "'") || (state === 'dq' && ch === '"') || (state === 'tpl' && ch === '`')) {
      state = 'code'; prev = ch; i++; continue;
    }
    i++;
  }
  return mask;
}

function isCode(mask, s, e) {
  for (let k = s; k < e; k++) if (!mask[k]) return false;
  return true;
}

function linesOf(p) { return readFileSync(p, 'utf-8').split('\n'); }
function findLine(lines, needle) {
  const i = lines.findIndex(l => l.includes(needle));
  return i === -1 ? -1 : i + 1;
}

// Mutant enumeration
const mutants = [];
let id = 0;

for (const t of TARGETS) {
  const lines = linesOf(WORK + '/' + t.file);
  for (let ln = 1; ln <= lines.length; ln++) {
    if (!t.ranges.some(([a, b]) => ln >= a && ln <= b)) continue;
    const line = lines[ln - 1];
    const trimmed = line.trim();
    if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) continue;
    const mask = codeMask(line);

    // O1
    for (let c = 0; c + 3 <= line.length; c++) {
      const seg = line.slice(c, c + 3);
      if ((seg === '===' || seg === '!==') && isCode(mask, c, c + 3)) {
        id += 1;
        mutants.push({ id, file: t.file, line: ln, col: c, fromLen: 3, replacement: seg === '===' ? '!==' : '===', op: 'O1', src: trimmed });
        c += 2;
      }
    }
    // O2 (2-char ops first, then 1-char)
    for (let c = 0; c < line.length; c++) {
      const two = line.slice(c, c + 2);
      if (isCode(mask, c, c + 2)) {
        if (two === '>=') { id += 1; mutants.push({ id, file: t.file, line: ln, col: c, fromLen: 2, replacement: '>', op: 'O2', src: trimmed }); c += 1; continue; }
        if (two === '<=') { id += 1; mutants.push({ id, file: t.file, line: ln, col: c, fromLen: 2, replacement: '<', op: 'O2', src: trimmed }); c += 1; continue; }
      }
      const ch = line[c];
      if (!isCode(mask, c, c + 1)) continue;
      if (ch === '>' && line[c - 1] !== '=') { id += 1; mutants.push({ id, file: t.file, line: ln, col: c, fromLen: 1, replacement: '>=', op: 'O2', src: trimmed }); continue; }
      if (ch === '<' && line[c + 1] !== '=') { id += 1; mutants.push({ id, file: t.file, line: ln, col: c, fromLen: 1, replacement: '<=', op: 'O2', src: trimmed }); continue; }
    }
    // O3
    for (let c = 0; c + 2 <= line.length; c++) {
      if (line.slice(c, c + 2) === '&&' && isCode(mask, c, c + 2)) {
        id += 1; mutants.push({ id, file: t.file, line: ln, col: c, fromLen: 2, replacement: '||', op: 'O3', src: trimmed });
        c += 2;
      }
    }
    // O4 numerics (hex first; decimals not overlapping hex)
    const hexSpans = [];
    let m;
    const hexRe = /\b0x[0-9A-Fa-f]+\b/g;
    while ((m = hexRe.exec(line)) !== null) {
      if (isCode(mask, m.index, m.index + m[0].length)) {
        hexSpans.push([m.index, m.index + m[0].length]);
        const bumped = '0x' + (parseInt(m[0], 16) + 1).toString(16);
        id += 1;
        mutants.push({ id, file: t.file, line: ln, col: m.index, fromLen: m[0].length, replacement: bumped, op: 'O4', src: trimmed + '  [' + m[0] + '->' + bumped + ']' });
      }
    }
    const decRe = /\b\d+\b/g;
    while ((m = decRe.exec(line)) !== null) {
      const s = m.index, e = m.index + m[0].length;
      if (hexSpans.some(([a, b]) => s < b && e > a)) continue;
      if (!isCode(mask, s, e)) continue;
      const bumped = String(Number(m[0]) + 1);
      id += 1;
      mutants.push({ id, file: t.file, line: ln, col: s, fromLen: m[0].length, replacement: bumped, op: 'O4', src: trimmed + '  [' + m[0] + '->' + bumped + ']' });
    }
    // O5
    const boolRe = /\b(true|false)\b/g;
    while ((m = boolRe.exec(line)) !== null) {
      const s = m.index, e = m.index + m[0].length;
      if (!isCode(mask, s, e)) continue;
      id += 1;
      mutants.push({ id, file: t.file, line: ln, col: s, fromLen: e - s, replacement: m[0] === 'true' ? 'false' : 'true', op: 'O5', src: trimmed + '  [' + m[0] + ' flip]' });
    }
    // O6 guard-call statement deletion
    const g = trimmed.match(/^([A-Za-z_$][A-Za-z0-9_$]*)\s*\(.*\)\s*;/);
    if (g && GUARD_NAMES.has(g[1])) {
      id += 1;
      mutants.push({ id, file: t.file, line: ln, col: 0, fromLen: 0, replacement: '', op: 'O6', src: trimmed + '  [DELETE GUARD LINE]', deleteLine: true });
    }
  }
}

// O7 curated string-literal sample mutants
const CURATED = [
  ["dist/utils/toml.js",       "join(', ')",                  "join(',')",                     'O7 array separator'],
  ["dist/utils/toml.js",       "return '\\\\u' +",              "return '\\\\U' +",                'O7 unicode escape prefix u->U'],
  ["dist/utils/toml.js",       "if (s === 'true')",           "if (s === 'TRUE')",             'O7 bare true compare'],
  ["dist/utils/toml.js",       "if (s === 'false')",          "if (s === 'FALSE')",            'O7 bare false compare'],
  ["dist/adapters/vibe.js",    "'# === AGENTS.md ==='",         "'# AGENTS.md'",                 'O7 EX-07 header delimiter'],
  ["dist/adapters/vibe.js",    "join('agents', sub.filename)",  "join('agentz', sub.filename)",  'O7 subagent write dir'],
  ["dist/adapters/vibe.js",    "join('skills', skill.name)",   "join('skillz', skill.name)",    'O7 skill write dir'],
  ["dist/runners/vibe.js",     "'-p', prompt, '--agent'",      "'-prompt', prompt, '--agent'",  'O7 -p flag'],
  ["dist/commands/import.js",  "'.vibe', 'config.toml'",       "'.vibex', 'config.toml'",       'O7 import config path'],
  ["dist/commands/import.js",  "'.vibe', 'mcp.json'",          "'.vibex', 'mcp.json'",          'O7 import mcp path'],
  ["dist/commands/import.js",  "'.vibe', 'skills'",            "'.vibex', 'skills'",            'O7 import skills path'],
  ["dist/commands/import.js",  "'.vibe', 'agents'",            "'.vibex', 'agents'",            'O7 import agents path'],
  ["dist/runners/git.js",      "prefixes: ['mistral',",         "prefixes: ['mistralx',",         'O7 detect: mistral model prefix mangled'],
  ["dist/runners/git.js",      "'codestral'], adapter: 'vibe'", "'codestralx'], adapter: 'vibe'", 'O7 detect: codestral model prefix mangled'],
  ["dist/runners/git.js",      "files: ['.vibe']",              "files: ['.vibex']",              'O7 detect: .vibe directory hint mangled'],
];
for (const [file, needle, repl, label] of CURATED) {
  const lines = linesOf(WORK + '/' + file);
  const ln = findLine(lines, needle);
  if (ln === -1) { console.log('CURATED-SKIP: ' + label + ' :: ' + needle); continue; }
  id += 1;
  mutants.push({ id, file, line: ln, col: -1, fromLen: 0, replacement: '', op: 'O7', src: lines[ln - 1].trim(), replaceFrom: needle, replaceTo: repl, note: label });
}

// Apply / run / restore
const originals = new Map();
for (const t of TARGETS) originals.set(t.file, readFileSync(WORK + '/' + t.file, 'utf-8'));

function applyMutant(mu) {
  const path = WORK + '/' + mu.file;
  const lines = readFileSync(path, 'utf-8').split('\n');
  const line = lines[mu.line - 1];
  let next;
  if (mu.op === 'O7') {
    next = line.replace(mu.replaceFrom, mu.replaceTo);
  } else if (mu.deleteLine) {
    next = '';
  } else {
    next = line.slice(0, mu.col) + mu.replacement + line.slice(mu.col + mu.fromLen);
  }
  if (next === line) throw new Error('mutant ' + mu.id + ' did not change ' + mu.file + ':' + mu.line);
  lines[mu.line - 1] = next;
  writeFileSync(path, lines.join('\n'), 'utf-8');
}

function runTests() {
  const r = spawnSync(process.execPath, ['--test', ...TEST_FILES], {
    cwd: WORK, encoding: 'utf-8', timeout: 120000,
  });
  const out = (r.stdout ?? '') + '\n' + (r.stderr ?? '');
  const failing = out.split('\n').filter(l => l.startsWith('not ok')).map(l => l.trim());
  return { code: r.status, timedOut: r.signal === 'SIGTERM' || r.status === null, out, failing };
}

if (DRY) {
  const perFile = {}, perOp = {};
  for (const mu of mutants) {
    perFile[mu.file] = (perFile[mu.file] ?? 0) + 1;
    perOp[mu.op] = (perOp[mu.op] ?? 0) + 1;
  }
  console.log('=== DRY RUN: mutant census ===');
  console.log('TOTAL ' + mutants.length);
  console.log('per file: ' + JSON.stringify(perFile));
  console.log('per op: ' + JSON.stringify(perOp));
  console.log('=== sample (first 12) ===');
  for (const mu of mutants.slice(0, 12)) console.log(mu.id, mu.op, mu.file + ':' + mu.line, '::', mu.src.slice(0, 110));
  console.log('=== guards (O6) ===');
  for (const mu of mutants.filter(x => x.op === 'O6')) console.log(mu.id, mu.file + ':' + mu.line, '::', mu.src.slice(0, 110));
  console.log('=== curated (O7) ===');
  for (const mu of mutants.filter(x => x.op === 'O7')) console.log(mu.id, mu.file + ':' + mu.line, '::', (mu.note ?? ''), '::', mu.src.slice(0, 80));
  process.exit(0);
}

const baseline = runTests();
if (baseline.code !== 0) {
  console.error('BASELINE FAILS - aborting, no mutants applied. Output tail:');
  console.error(baseline.out.split('\n').slice(-25).join('\n'));
  process.exit(2);
}
console.log('BASELINE GREEN (' + TEST_FILES.length + ' test files). Running ' + mutants.length + ' mutants...');

writeFileSync(RESULTS, '', 'utf-8');
let killed = 0, survived = 0, syntax = 0, timeouts = 0;
for (const mu of mutants) {
  const path = WORK + '/' + mu.file;
  try {
    applyMutant(mu);
  } catch (e) {
    syntax += 1;
    writeFileSync(RESULTS, JSON.stringify({ id: mu.id, op: mu.op, file: mu.file, line: mu.line, note: String(e.message), status: 'not-applied', src: mu.src.slice(0, 160) }) + '\n', { flag: 'a' });
    continue;
  }
  let res;
  try {
    res = runTests();
  } finally {
    writeFileSync(path, originals.get(mu.file), 'utf-8');
  }
  const isSyntax = /SyntaxError/.test(res.out);
  let status;
  if (isSyntax) { status = 'syntax'; syntax += 1; }
  else if (res.code === 0) { status = 'SURVIVED'; survived += 1; }
  else if (res.timedOut) { status = 'killed(timeout)'; killed += 1; timeouts += 1; }
  else { status = 'killed'; killed += 1; }
  writeFileSync(RESULTS, JSON.stringify({
    id: mu.id, op: mu.op, file: mu.file, line: mu.line, src: mu.src.slice(0, 160),
    note: mu.note ?? '', status, failing: res.failing.slice(0, 8),
  }) + '\n', { flag: 'a' });
  if (status === 'SURVIVED') console.log('SURVIVED id=' + mu.id + ' ' + mu.file + ':' + mu.line + ' :: ' + mu.src.slice(0, 130));
  if (mu.id % 25 === 0) console.log('progress ' + mu.id + '/' + mutants.length + ' killed=' + killed + ' survived=' + survived + ' syntax=' + syntax);
}

for (const [f, content] of originals) writeFileSync(WORK + '/' + f, content, 'utf-8');
console.log('=== DONE ===');
console.log(JSON.stringify({ total: mutants.length, killed, survived, syntax, timeouts }));
