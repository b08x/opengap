import type { HarnessProbe } from '../types.js';
import { vibeHarness } from './vibe.js';
import { codexHarness } from './codex.js';
import { opencodeHarness } from './opencode.js';
import { antigravityHarness } from './antigravity.js';

/** Thin probe-spawn registry — used only by live validation, never by `run`. */
export const HARNESS_PROBES: Record<string, HarnessProbe> = {
  vibe: vibeHarness,
  codex: codexHarness,
  opencode: opencodeHarness,
  antigravity: antigravityHarness,
};

export function listHarnessIds(): string[] {
  return Object.keys(HARNESS_PROBES);
}

export function getHarness(id: string): HarnessProbe | undefined {
  return HARNESS_PROBES[id];
}
