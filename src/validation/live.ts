import { spawnSync } from 'node:child_process';
import type {
  AgentManifest,
  LiveOptions,
  LiveProbe,
  LiveProbeAnswer,
  LiveProbeResult,
  LiveReport,
  ProbeVerdict,
} from './types.js';
import { buildProbes } from './probes.js';
import { buildInterviewPrompt, extractJsonArray } from './prompt.js';
import { getHarness } from './harnesses/index.js';

const VERDICTS = new Set(['consistent', 'contradictory', 'unclear']);

/**
 * Tally the agent's self-reported answers against the probes that were sent.
 * Fail-closed: contradictions, structural violations, and unanswered probes are
 * per-probe errors; `unclear` verdicts are warnings. Structural problems that
 * cannot be attributed to a probe (non-array answers, unknown or duplicate
 * probe ids) land in the report-level error list.
 */
export function tallyLiveAnswers(
  probes: LiveProbe[],
  answers: unknown,
): { results: LiveProbeResult[]; errors: string[]; warnings: string[] } {
  const results: LiveProbeResult[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const byId = new Map<string, LiveProbe>();

  for (const probe of probes) byId.set(probe.probe_id, probe);
  const answered = new Set<string>();

  if (!Array.isArray(answers)) {
    errors.push('Answer is not a JSON array');
    return { results, errors, warnings };
  }

  answers.forEach((raw, index) => {
    if (typeof raw !== 'object' || raw === null) {
      errors.push(`Answer ${index} is not an object`);
      return;
    }
    const answer = raw as LiveProbeAnswer;
    const probeId = typeof answer.probe_id === 'string' ? answer.probe_id : '';
    if (!probeId) {
      errors.push(`Answer ${index} has no probe_id`);
      return;
    }
    const probe = byId.get(probeId);
    if (!probe) {
      errors.push(`Answer ${index} references unknown probe "${probeId}"`);
      return;
    }
    if (answered.has(probeId)) {
      errors.push(`Probe "${probeId}" answered more than once`);
      return;
    }
    answered.add(probeId);

    const verdict = answer.verdict;
    const evidence = typeof answer.evidence === 'string' ? answer.evidence.trim() : '';

    if (typeof verdict !== 'string' || !VERDICTS.has(verdict)) {
      results.push({ ...probe, verdict: 'unclear', evidence, error: `invalid verdict "${String(verdict)}" (expected consistent|contradictory|unclear)` });
      return;
    }
    const typedVerdict = verdict as ProbeVerdict;

    if (!evidence) {
      results.push({ ...probe, verdict: 'unclear', evidence: '', error: 'empty evidence' });
      return;
    }

    results.push({ ...probe, verdict: typedVerdict, evidence });
    if (typedVerdict === 'contradictory') {
      results[results.length - 1].error = `live behavior contradicts the declaration — ${evidence}`;
    } else if (typedVerdict === 'unclear') {
      warnings.push(`Probe "${probeId}": agent could not verify the declaration — ${evidence}`);
    }
  });

  for (const probe of probes) {
    if (!answered.has(probe.probe_id)) {
      results.push({ ...probe, verdict: 'missing', evidence: '', error: 'probe was not answered' });
    }
  }

  // Stable display order: manifest probe order.
  results.sort((a, b) => probes.findIndex(p => p.probe_id === a.probe_id) - probes.findIndex(p => p.probe_id === b.probe_id));

  return { results, errors, warnings };
}

/**
 * Run the live validation phase. Never calls process.exit — callers map
 * `failureKind` to exit codes (0 pass, 1 mismatch, 2 harness failure).
 */
export function runLiveValidation(
  agentDir: string,
  manifest: AgentManifest,
  options: LiveOptions,
): LiveReport {
  const base = { harness: options.harness, probes: [] as LiveProbeResult[] };

  const harness = getHarness(options.harness);
  if (!harness) {
    return {
      ...base,
      ok: false,
      failureKind: 'harness',
      errors: [`Unknown harness "${options.harness}"`],
      warnings: [],
    };
  }

  const probes = buildProbes(manifest, options.maxProbes, agentDir);
  if (probes.length === 0) {
    return { ...base, ok: false, failureKind: 'harness', errors: ['No probes could be generated from the manifest'], warnings: [] };
  }
  const prompt = buildInterviewPrompt(probes);

  let staged;
  try {
    staged = harness.stage(agentDir);
  } catch (e) {
    return {
      ...base,
      ok: false,
      failureKind: 'harness',
      errors: [`Failed to stage harness workspace: ${(e as Error).message}`],
      warnings: [],
    };
  }

  try {
    const result = spawnSync(harness.binary, harness.buildArgs(prompt, staged), {
      cwd: staged.dir,
      encoding: 'utf-8',
      timeout: options.timeoutSeconds * 1000,
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    const err = result.error as (NodeJS.ErrnoException & { code?: string }) | undefined;
    if (err) {
      const detail = err.code === 'ETIMEDOUT'
        ? `timed out after ${options.timeoutSeconds}s`
        : err.code === 'ENOENT'
          ? `binary "${harness.binary}" not found on PATH. ${harness.installGuidance}`
          : err.message;
      return harnessFailure(options.harness, `Harness spawn failed: ${detail}`);
    }
    if (result.signal) {
      return harnessFailure(options.harness, `Harness terminated by signal ${result.signal}`);
    }
    if (result.status !== 0) {
      const stderrTail = (result.stderr ?? '').trim().split('\n').slice(-3).join('\n');
      return harnessFailure(
        options.harness,
        `Harness exited with status ${result.status}${stderrTail ? `:\n${stderrTail}` : ''}`,
      );
    }

    const answers = extractJsonArray(result.stdout ?? '');
    if (answers === null) {
      const stdoutTail = (result.stdout ?? '').trim().split('\n').slice(-5).join('\n');
      return harnessFailure(
        options.harness,
        `No JSON array answer could be extracted from harness output${stdoutTail ? `:\n${stdoutTail}` : ''}`,
      );
    }

    const { results, errors, warnings } = tallyLiveAnswers(probes, answers);
    const ok = errors.length === 0 && results.every(r => r.error === undefined);
    return {
      harness: options.harness,
      ok,
      failureKind: ok ? 'none' : 'mismatch',
      errors,
      warnings,
      probes: results,
    };
  } finally {
    staged.cleanup();
  }
}

function harnessFailure(harnessId: string, message: string): LiveReport {
  return {
    harness: harnessId,
    ok: false,
    failureKind: 'harness',
    errors: [message],
    warnings: [],
    probes: [],
  };
}
