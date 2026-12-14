import type { AgentManifest } from '../utils/loader.js';

export type ProbeVerdict = 'consistent' | 'contradictory' | 'unclear';

/** A single manifest-derived probe: the declaration under test plus the question asked of the live agent. */
export interface LiveProbe {
  probe_id: string;
  /** The declaration, quoted verbatim from the manifest. */
  declaration: string;
  question: string;
}

/** One item of the agent's self-reported JSON answer. */
export interface LiveProbeAnswer {
  probe_id: string;
  verdict?: string;
  evidence?: string;
}

/** Probe plus the live outcome. `missing` means the agent never answered it. */
export interface LiveProbeResult extends LiveProbe {
  verdict: ProbeVerdict | 'missing';
  evidence: string;
  /** Per-probe failure detail (contradiction, invalid answer, or unanswered). */
  error?: string;
}

/** A harness-staged temporary workspace with a best-effort cleanup callback. */
export interface StagedWorkspace {
  dir: string;
  /** Sanitized agent name to select at launch, when the harness needs one. */
  agentName?: string;
  /** Harness-specific session config overrides (e.g. codex `-c key=value`). */
  configOverrides?: string[];
  cleanup: () => void;
}

/**
 * Thin probe-spawn layer entry. `stage` materializes the agent's export bundle
 * in a temporary workspace; `buildArgs` produces the non-interactive argv that
 * sends the interview prompt to the harness binary run in that workspace.
 */
export interface HarnessProbe {
  id: string;
  binary: string;
  installGuidance: string;
  stage: (agentDir: string) => StagedWorkspace;
  buildArgs: (prompt: string, staged: StagedWorkspace) => string[];
}

export interface LiveOptions {
  harness: string;
  timeoutSeconds: number;
  maxProbes: number;
}

export type LiveFailureKind = 'none' | 'mismatch' | 'harness';

export interface LiveReport {
  harness: string;
  /** True when live validation would exit 0. */
  ok: boolean;
  failureKind: LiveFailureKind;
  errors: string[];
  warnings: string[];
  probes: LiveProbeResult[];
}

export type { AgentManifest };
