/**
 * Strict, dependency-free TOML serializer and line-based parser for the
 * flat/shallow schemas used by the Mistral Vibe adapter
 * (.vibe/config.toml and .vibe/agents/*.toml).
 *
 * Supported subset:
 *   - bare keys ([A-Za-z0-9_-]+), quoted keys
 *   - values: strings (basic + literal), numbers, booleans,
 *     arrays of those scalars
 *   - [table] headers (single level)
 *   - full-line comments (#) outside strings
 *   - basic string escapes: \b \t \n \f \r \" \\ \uXXXX \UXXXXXXXX
 *
 * Anything else is a TomlParseError or a serialization error — no silent
 * munging, so hostile inputs fail loudly (import aborts naming the file).
 */

export type TomlScalar = string | number | boolean;
export type TomlValue = TomlScalar | TomlScalar[];
export type TomlTable = Record<string, TomlValue>;

export class TomlParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TomlParseError';
  }
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

/** Escape a string for a TOML basic (double-quoted) string. */
export function escapeTomlString(value: string): string {
  let out = '';
  for (const ch of value) {
    out += escapeTomlChar(ch);
  }
  return out;
}

function escapeTomlChar(ch: string): string {
  const simple: Record<string, string> = {
    '"': '\\"',
    '\\': '\\\\',
    '\b': '\\b',
    '\t': '\\t',
    '\n': '\\n',
    '\f': '\\f',
    '\r': '\\r',
  };
  if (simple[ch] !== undefined) return simple[ch];
  const code = ch.codePointAt(0) ?? 0;
  if (isTomlControlChar(code)) return '\\u' + code.toString(16).padStart(4, '0');
  return ch;
}

function isTomlControlChar(code: number): boolean {
  return code < 0x20 || code === 0x7f;
}

/** Render a scalar or scalar array as a TOML value string. */
export function formatTomlValue(value: TomlValue): string {
  if (typeof value === 'string') return '"' + escapeTomlString(value) + '"';
  if (typeof value === 'number') return toTomlNumber(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return '[' + value.map(formatTomlValue).join(', ') + ']';
  throw new Error(`Cannot serialize unsupported TOML value: ${String(value)}`);
}

function toTomlNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`Cannot serialize non-finite number in TOML: ${String(value)}`);
  }
  return String(value);
}

/**
 * Serialize a flat/shallow document. Top-level scalars and scalar arrays are
 * emitted as `key = value` pairs in insertion order; plain nested objects are
 * emitted as `[table]` sections with flat pairs (one nesting level only).
 */
export function serializeToml(document: Record<string, unknown>): string {
  const lines: string[] = [];
  appendTomlScalars(lines, document);
  appendTomlSections(lines, document);
  return lines.length > 0 ? lines.join('\n') + '\n' : '';
}

function appendTomlScalars(lines: string[], document: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(document)) {
    if (isPlainTomlObject(value)) continue;
    lines.push(`${tomlKey(key)} = ${formatTomlValue(value as TomlValue)}`);
  }
}

function appendTomlSections(lines: string[], document: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(document)) {
    if (!isPlainTomlObject(value)) continue;
    const section = value as Record<string, unknown>;
    lines.push('', `[${tomlKey(key)}]`);
    appendTomlScalars(lines, section);
  }
}

function tomlKey(key: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error(`Cannot serialize TOML key (bare key charset only): "${key}"`);
  }
  return key;
}

function isPlainTomlObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// Parsing (line-based; aborts on anything it cannot parse)
// ---------------------------------------------------------------------------

/**
 * Parse a small TOML document into a nested record.
 * Top-level keys map to scalar/array values; [table] headers produce nested
 * plain objects (one level).
 */
export function parseToml(source: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;
  for (const rawLine of source.split(/\r?\n/)) {
    current = processTomlLine(rawLine, root, current);
  }
  return root;
}

function processTomlLine(
  line: string,
  root: Record<string, unknown>,
  current: Record<string, unknown>,
): Record<string, unknown> {
  const trimmed = stripTomlComment(line).trim();
  if (trimmed === '') return current;
  if (trimmed.startsWith('[')) return enterTomlTable(trimmed, root);
  parseTomlKeyValue(trimmed, current);
  return current;
}

/**
 * Remove a trailing comment that is outside any quoted string.
 * Escape pairs inside basic strings are preserved VERBATIM: the backslash and
 * the escaped character are both copied (a lone trailing backslash is kept and
 * rejected by the value parser), and the escaped character never toggles quote
 * state or starts a comment, so the raw escape sequence reaches the value
 * parser and the unescape chain executes.
 */
function stripTomlComment(line: string): string {
  let state = { inString: false, inLiteral: false };
  let out = '';
  let i = 0;
  while (i < line.length) {
    const pair = tomlEscapePairAt(line, i, state.inString);
    if (pair !== null) {
      out += pair;
      i += 2;
      continue;
    }
    const ch = line[i];
    state = scanTomlQuote(ch, state.inString, state.inLiteral);
    if (startsTomlComment(ch, state)) return out;
    out += ch;
    i++;
  }
  return out;
}

/**
 * The escape pair (backslash + next char) at position i inside a basic string,
 * or null when there is none. Outside a basic string a backslash is not an
 * escape per strict TOML (it flows through to the key/value parsers, which
 * reject it loudly).
 */
function tomlEscapePairAt(text: string, i: number, inString: boolean): string | null {
  if (text[i] !== '\\' || !inString) return null;
  return text[i] + (text[i + 1] ?? '');
}

/** True when a '#' outside any quoted string starts a comment. */
function startsTomlComment(ch: string, state: { inString: boolean; inLiteral: boolean }): boolean {
  return ch === '#' && !state.inString && !state.inLiteral;
}

function scanTomlQuote(ch: string, inString: boolean, inLiteral: boolean): { inString: boolean; inLiteral: boolean } {
  if (ch === '"' && !inLiteral) return { inString: !inString, inLiteral: false };
  if (ch === "'" && !inString) return { inString: false, inLiteral: !inLiteral };
  return { inString, inLiteral };
}

function enterTomlTable(header: string, root: Record<string, unknown>): Record<string, unknown> {
  const match = header.match(/^\[\s*([^[\]]+?)\s*\]$/);
  if (!match) throw new TomlParseError(`Invalid TOML table header: ${header}`);
  const name = match[1].trim();
  assertTomlKeyName(name);
  const existing = root[name];
  return reuseOrCreateTomlTable(root, name, existing);
}

function reuseOrCreateTomlTable(
  root: Record<string, unknown>,
  name: string,
  existing: unknown,
): Record<string, unknown> {
  if (existing === undefined) {
    const table: Record<string, unknown> = {};
    root[name] = table;
    return table;
  }
  if (isPlainTomlObject(existing)) return existing as Record<string, unknown>;
  throw new TomlParseError(`TOML key "${name}" already has a scalar value`);
}

function parseTomlKeyValue(line: string, table: Record<string, unknown>): void {
  const eq = findTomlAssignment(line);
  const rawKey = line.slice(0, eq).trim();
  const rawValue = line.slice(eq + 1).trim();
  if (rawKey === '') throw new TomlParseError(`Missing key in TOML line: ${line}`);
  const key = unquoteTomlKey(rawKey);
  assertTomlKeyName(key);
  if (Object.prototype.hasOwnProperty.call(table, key)) {
    throw new TomlParseError(`Duplicate TOML key: ${key}`);
  }
  table[key] = parseTomlValue(rawValue);
}

function findTomlAssignment(line: string): number {
  const eq = line.indexOf('=');
  if (eq === -1) throw new TomlParseError(`Missing "=" in TOML line: ${line}`);
  return eq;
}

function assertTomlKeyName(key: string): void {
  if (/^[A-Za-z0-9_-]+$/.test(key)) return;
  throw new TomlParseError(`Invalid TOML key: "${key}"`);
}

function unquoteTomlKey(rawKey: string): string {
  const basic = rawKey.match(/^"((?:[^"\\]|\\.)*)"$/);
  if (basic) return unescapeTomlString(basic[1]);
  const literal = rawKey.match(/^'([^']*)'$/);
  if (literal) return literal[1];
  return rawKey;
}

function parseTomlValue(raw: string): TomlValue {
  const s = raw.trim();
  if (s === '') throw new TomlParseError('Empty TOML value');
  if (s.startsWith('"')) return parseBasicTomlString(s);
  if (s.startsWith("'")) return parseLiteralTomlString(s);
  return parseTomlNonStringValue(s);
}

function parseTomlNonStringValue(s: string): TomlValue {
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s.startsWith('[')) return parseTomlArray(s);
  if (/^[+-]?(\d+(\.\d+)?|\.\d+)$/.test(s)) return Number(s);
  throw new TomlParseError(`Invalid TOML value: ${s}`);
}

function parseBasicTomlString(s: string): string {
  const match = s.match(/^"((?:[^"\\]|\\.)*)"$/);
  if (!match) throw new TomlParseError(`Unterminated TOML string: ${s}`);
  return unescapeTomlString(match[1]);
}

function parseLiteralTomlString(s: string): string {
  const match = s.match(/^'([^']*)'$/);
  if (!match) throw new TomlParseError(`Unterminated TOML literal string: ${s}`);
  return match[1];
}

function parseTomlArray(raw: string): TomlScalar[] {
  const match = raw.match(/^\[(.*)\]$/);
  if (!match) throw new TomlParseError(`Unterminated TOML array: ${raw}`);
  const inner = match[1].trim();
  if (inner === '') return [];
  return splitTomlArrayItems(inner).map(item => parseTomlValue(item) as TomlScalar);
}

/** True when a comma separates array items (outside any quoted string). */
function isTomlArraySeparator(ch: string, state: { inString: boolean; inLiteral: boolean }): boolean {
  return ch === ',' && !state.inString && !state.inLiteral;
}

/**
 * Split array items on commas outside quoted strings. Escape pairs inside
 * basic strings are kept verbatim in each item (an escaped quote or comma
 * never ends the string or splits an item); items are parsed — and their
 * escapes unescaped — by parseTomlValue.
 */
export function splitTomlArrayItems(inner: string): string[] {
  const items: string[] = [];
  let current = '';
  let state = { inString: false, inLiteral: false };
  let i = 0;
  while (i < inner.length) {
    const pair = tomlEscapePairAt(inner, i, state.inString);
    if (pair !== null) {
      current += pair;
      i += 2;
      continue;
    }
    const ch = inner[i];
    state = scanTomlQuote(ch, state.inString, state.inLiteral);
    current = accumulateTomlArrayItem(items, current, ch, state);
    i++;
  }
  if (current.trim() !== '') items.push(current.trim());
  return items;
}

/** Push the accumulated item on a separator, otherwise keep accumulating. */
function accumulateTomlArrayItem(
  items: string[],
  current: string,
  ch: string,
  state: { inString: boolean; inLiteral: boolean },
): string {
  if (!isTomlArraySeparator(ch, state)) return current + ch;
  items.push(current.trim());
  return '';
}

/** Resolve TOML basic-string escapes. */
export function unescapeTomlString(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch !== '\\') { out += ch; continue; }
    const advanced = unescapeTomlEscape(input, i);
    out += advanced.value;
    i += advanced.consumed;
  }
  return out;
}

/** Simple TOML escapes (\\b \\t \\n \\f \\r \\" \\\\). */
const TOML_SIMPLE_ESCAPES: Record<string, string> = {
  b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\',
};

/** Width in hex digits of \\uXXXX / \\UXXXXXXXX escapes (only U/u are valid escape chars). */
const TOML_UNICODE_ESCAPE_WIDTH = new Map<string, number>([['u', 4], ['U', 8]]);

function unescapeTomlEscape(input: string, i: number): { value: string; consumed: number } {
  return decodeTomlEscape(requireTomlEscapeChar(input, i), input, i);
}

/** The character after a backslash; fails loudly on a dangling escape. */
function requireTomlEscapeChar(input: string, i: number): string {
  const esc = input[i + 1];
  if (esc === undefined) throw new TomlParseError('Dangling TOML escape at end of string');
  return esc;
}

function decodeTomlEscape(esc: string, input: string, i: number): { value: string; consumed: number } {
  const simple = TOML_SIMPLE_ESCAPES[esc];
  if (simple !== undefined) return { value: simple, consumed: 1 };
  return unescapeTomlUnicode(esc, input, i);
}

function unescapeTomlUnicode(esc: string, input: string, i: number): { value: string; consumed: number } {
  const width = TOML_UNICODE_ESCAPE_WIDTH.get(esc);
  if (width === undefined) {
    throw new TomlParseError(`Invalid TOML escape sequence: \\${esc}`);
  }
  return decodeTomlUnicode(input, i + 2, width);
}

function decodeTomlUnicode(input: string, start: number, width: number): { value: string; consumed: number } {
  const hex = input.slice(start, start + width);
  if (!isTomlHexEscape(hex, width)) {
    throw new TomlParseError(`Invalid TOML unicode escape: \\${tomlUnicodeEscapeChar(width)}${hex}`);
  }
  const code = parseInt(hex, 16);
  return { value: String.fromCodePoint(code), consumed: 1 + width };
}

function isTomlHexEscape(hex: string, width: number): boolean {
  return hex.length === width && /^[0-9a-fA-F]+$/.test(hex);
}

function tomlUnicodeEscapeChar(width: number): string {
  return width === 4 ? 'u' : 'U';
}
