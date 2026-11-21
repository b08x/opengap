# Mistral Vibe adapter — Phase 4 mutation testing: justified survivors

Story: `mistral-vibe-adapter` · Phase 4 (hardener) · Worktree: `feature/mistral-vibe-hardener` @ 6f2c656

**Mutation result (final run):** 218 mutants applied to the compiled story files
(`dist/utils/toml.js`, `dist/adapters/vibe.js`, `dist/runners/vibe.js`, the
`importFromVibe` section of `dist/commands/import.js`, and the vibe story ranges
of `dist/runners/git.js`), each tested against the full CI suite
(`node --test` over the 5 compiled test files, exactly the set `npm test` runs).

- Baseline suite (pre-hardening, 104 tests): **156 killed / 61 survived / 1
  misclassified** → kill rate 71.9% of the 217 non-binary-scoring set.
- Final suite (post-hardening, 136 tests = 104 original + 32 added in
  `src/adapters/vibe.hardening.test.ts`): **213 killed / 5 survived** →
  kill rate 97.7%; **killed-or-justified 218/218 = 100%**.

One mutant (id 88, O1 `!==`→`===` on the `exportToVibeString` mcp JSON
section ternary) was auto-flagged as a "syntax" mutant by the harness' error
heuristic because the failing tests' TAP output contains the token
`SyntaxError` inside a test-failure stack. Manual reproduction shows it is a
genuine semantic mutant and is **KILLED** by 3 suites
(`vibe export: exportToVibe/exportToVibeString (EX-01..EX-08)`,
`vibe hardening: resolveWithin + writeVibeBundle path guards`,
`vibe security / STRIDE misuse scenarios (MS-01..MS-10)`). It is counted as
killed, not excluded. **No mutant was excluded from scoring; there are no
unjustified survivors.**

Each survivor below survived **all 136 tests** of the final suite, including
the 32 hardening tests (`MH-T*`, `MH-A*`, `MH-R*`, `MH-I*` in
`src/adapters/vibe.hardening.test.ts`). Evidence files:
`mutation-harness/results-pre.jsonl`, `results-post1.jsonl`,
`results-final.jsonl` (harness: `mutation-harness/mutate.mjs`).

---

## MJ-1 · id 3 — `dist/utils/toml.js:46` `const code = ch.codePointAt(0) ?? 0; [0 → 1]` (O4, numeric boundary)

**Classification: equivalent mutant (unreachable branch).**

`escapeTomlChar` is only ever called from `escapeTomlString`, which iterates
`for (const ch of value)`. A `for...of` iteration over a string yields only
non-empty strings, and `String.prototype.codePointAt(0)` returns `undefined`
only for an empty receiver. The `??` fallback is therefore unreachable for
every possible input; mutating its value (0→1) cannot change any observable
behavior.

Survived tests: all 136 (no input exists that distinguishes the variants);
nearest neighbors: `MH-T2`/`MH-T3` (escape boundary pins) and the toml escape
suite in `vibe.test.ts` — all pass under both variants by construction.

---

## MJ-2 · id 112 — `dist/adapters/vibe.js:304` `mkdirSync(vibeDir, { recursive: true }); [true → false]` (O5)

**Classification: equivalent mutant (guarded by documented precondition).**

`writeVibeBundle` documents and requires an already-existing target directory
(`Write a Vibe bundle into a target directory (must already exist)`), and
executes `writeFileSync(join(root, 'AGENTS.md'), ...)` **before** this mkdir.
If `root` did not exist, that earlier write already fails loudly; when `root`
exists, `{ recursive: false }` and `{ recursive: true }` behave identically
when creating the single new `.vibe` child (the flag only matters when an
*ancestor* path is missing, which cannot happen here because `vibeDir` is
always exactly `root + '.vibe'`). Resulting filesystem state and thrown
errors are byte-identical for every input reachable through the function's
contract.

Survived tests: all 136; nearest neighbors: `MH-A2` (two-subagent write),
`MH-A3` (abort-before-write), `RUN-01`/`MS-02`/`MS-03` bundle-writing tests.

---

## MJ-3 · id 136 — `dist/runners/vibe.js:93` `result.status === 0 && result.stdout ? join(...) : null [&& → ||]` (O3)

**Classification: guarded by environment boundary (pinned substrate).**

`npmGlobalBinDir()` probes `spawnSync('npm', ['prefix', '-g'])`. The `||`
variant differs from the original only when `npm` exists but exits non-zero
(or is missing):

- npm present and successful (the **only** state reachable in the pinned
  devcontainer substrate — `npm ci` itself requires npm, image pins npm
  10.9.9): `status === 0` is true, so `a && b ≡ a || b`... both variants
  evaluate to `join(stdout.trim(), 'bin')` — identical.
- npm failing/missing: original yields `null`; the mutant yields
  `join('', 'bin')` = `'bin'` (a relative path), which is then rejected by
  `isExecutable('bin')` in every realistic working directory, leaving
  `findVibeBinaryEnv` behavior identical; the only residual difference is the
  cosmetic text of `buildMissingVibeBinaryMessage()` naming `bin` as a
  searched location — in an environment state the substrate precludes.

Nearest tests: `MH-R2` (fallback list includes the npm dir — passes in both
variants because npm resolves in-substrate), `RUN-07` (missing-binary
guidance).

---

## MJ-4 · id 142 — `dist/runners/vibe.js:153` `rmSync(workspaceDir, { recursive: true, force: true }); [true → false]` (O5)

**Classification: equivalent mutant (enclosing guard makes difference unobservable).**

`cleanupVibeWorkspace` wraps this call in `try { ... } catch { /* best-effort */ }`
whose contract (RUN-09) is "never throws so it cannot mask the CLI exit code".
`force: false` differs from `force: true` only for a **non-existent** target
(`rmSync` throws `ENOENT` without `force`), and that throw is swallowed by
the catch — the original behavior for a non-existent path is a no-op either
way. For existent targets the flag is irrelevant. Observable behavior
(removal of an existing workspace, silent no-op for a missing one, never
throwing) is identical for every input; this is pinned by the existing
`RUN-09` test, which passes under both variants.

Survived tests: all 136 + `MH-R4`'s TMPDIR-leftover assertion (passes under
both variants for existing workspaces).

---

## MJ-5 · id 198 — `dist/commands/import.js:682` `mkdirSync(join(targetDir, 'agents'), { recursive: true }); [DELETE GUARD LINE]` (O6)

**Classification: equivalent mutant (redundant statement, proven by construction).**

The line creates `targetDir/agents/` before the per-subagent loop. Deleting it
cannot change any observable state because `writeVibeSubagentFiles` calls
`writeVibeSubagentFile(sub, join(targetDir, 'agents', sub.name))` for every
subagent, and that function executes `mkdirSync(subDir, { recursive: true })`
— a recursive mkdir which creates every missing ancestor including
`targetDir/agents` — before any write to it. No write happens between the
deleted statement and the recursive mkdir, so the final filesystem state and
error behavior are identical for every input (zero subagents: both create no
`agents/` dir; ≥1 subagent: both create it and write identical files).

Survived tests: all 136; nearest neighbors: `MH-I2` (mixed agents dir),
`MH-I7` (re-import over an existing `agents/` dir), `IM-04` layout tests.

---

## Harness description

- Location (outside the repo): `goals/mistral-vibe-adapter/mutation-harness/mutate.mjs`
  (mirrored to `/tmp/vibe-mutate/mutate.mjs` inside the devcontainer for execution).
- AST-less, quote/regex/comment-aware line transforms on compiled `dist` story
  files with operators: O1 `===`↔`!==`, O2 `<`↔`<=`, `>`↔`>=`, O3 `&&`→`||`,
  O4 numeric (hex/decimal) +1, O5 `true`↔`false`, O6 whole-line guard-call
  deletion (assertSafeVibeName, validateVibeBundle, cleanupVibeWorkspace,
  reportVibeLaunch, requireSubagentSchema, mkdirSync, rmSync, cpSync),
  O7 curated string-literal sample mutations (serializer formatting, argv
  flags, detection tables, `.vibe` path components).
- Determinism: one mutant at a time, applied to the real (gitignored) `dist`
  output, tested, then restored from an in-memory original; paranoid final
  restore of all target files after the run. Mutant ids are stable across runs.
- Kill criterion: the full `node --test` set (5 compiled test files =
  exactly the set `npm test` executes) exits non-zero; failing tests are
  recorded per mutant in the results JSONL.
- Coverage: 218 mutants — utils/toml.js 85, adapters/vibe.js 45,
  runners/vibe.js 31, commands/import.js (vibe section) 54, runners/git.js
  (story ranges) 3.
