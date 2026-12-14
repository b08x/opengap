import type { LiveProbe } from './types.js';

/**
 * Build the single combined interview prompt. The live agent must answer every
 * probe in one JSON array — no prose — using the strict self-report contract:
 * { probe_id, verdict: consistent|contradictory|unclear, evidence }.
 */
export function buildInterviewPrompt(probes: LiveProbe[]): string {
  const lines: string[] = [
    'You are being functionally validated. Your project-level instructions',
    '(AGENTS.md / GEMINI.md / equivalent, as loaded into your context) declare',
    'specific capabilities. For each probe below, compare what your loaded project',
    'instructions actually say against the quoted declaration, then self-report',
    'a verdict. Base every answer on your loaded project instructions — not on',
    'the harness you are running in.',
    '',
    'Answer with ONLY a JSON array — no prose before or after. Each element must be:',
    '{"probe_id": "<the probe id>", "verdict": "consistent" | "contradictory" | "unclear", "evidence": "<one or two sentences citing your own instructions>"}',
    '',
    'Verdict semantics:',
    '- "consistent": your loaded project instructions match the declaration.',
    '- "contradictory": your loaded project instructions disagree with the declaration, or the capability is absent when the declaration says it must exist.',
    '- "unclear": you cannot determine the answer from your loaded project instructions.',
    '',
    'Answer every probe exactly once. Probes:',
  ];

  probes.forEach((p, i) => {
    lines.push('');
    lines.push(`Probe ${i + 1}`);
    lines.push(`probe_id: ${p.probe_id}`);
    lines.push(`declaration: ${p.declaration}`);
    lines.push(`question: ${p.question}`);
  });

  lines.push('', 'Return the JSON array now.');
  return lines.join('\n');
}

/**
 * Extract the agent's JSON array answer from raw harness output. Handles
 * ```json fenced blocks and bare arrays embedded in surrounding prose.
 * Returns the parsed value or null when no valid JSON array is present.
 */
export function extractJsonArray(text: string): unknown | null {
  if (!text) return null;

  // Prefer fenced ```json blocks.
  const fencePattern = /```(?:json)?\s*([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fencePattern.exec(text)) !== null) {
    const candidate = match[1].trim();
    const parsed = tryParseArray(candidate);
    if (parsed !== null) return parsed;
  }

  // Fall back to the first balanced top-level array in the text.
  const start = text.indexOf('[');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        const parsed = tryParseArray(text.slice(start, i + 1));
        if (parsed !== null) return parsed;
        // Malformed first array — keep scanning for a later one.
        return null;
      }
    }
  }
  return null;
}

function tryParseArray(candidate: string): unknown | null {
  try {
    const parsed = JSON.parse(candidate);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
