# Plan: Export Model Provider Adaptation & Interactive Wizard

## Solution Approach

Add a shared, export-time model discovery and adaptation pipeline invoked by `opengap export` for all model-bearing formats (everything except `system-prompt`). Discovery checks the target harness's local config file first, then supplements with API-key environment variables (including fetching the latest models from OpenRouter when `OPENROUTER_API_KEY` or an OpenRouter provider is available) and local runtimes (Ollama). For `vibe` (`mistral-vibe`), any OpenAI-compatible provider/API (including OpenRouter, OpenAI, custom `api_base`, or local endpoints) is treated as a valid target provider. In interactive TTY sessions, `opengap export` launches a `chalk` + `inquirer` wizard when `--wizard` is passed or when any exported agent's model is unset or unavailable; in non-interactive mode (`--no-interactive`, `--yes`, or non-TTY), it deterministically auto-adapts models without prompting. If zero providers/models are discovered and no `--model` override is given, the CLI exits non-zero with an actionable error listing all checked paths, env vars, and endpoints. Pure `exportTo*` adapter functions remain deterministic and accept optional resolved model overrides, and source `agent.yaml` files are never mutated.

## Ordered Steps

### 1. Provider & Model Discovery (`src/utils/model-discovery.ts`)
- Define `DiscoveredProvider`, `DiscoveredModel`, and `DiscoveryResult` (including `checkedSources`: `configPaths`, `envVars`, `localEndpoints`).
- Implement target-config readers (using existing `src/utils/toml.ts` for TOML and `JSON.parse` for JSON) for:
  - `vibe` (`$VIBE_HOME/config.toml` or `~/.vibe/config.toml`)
  - `codex` (`$CODEX_HOME/config.toml` or `~/.codex/config.toml`, plus `codex.json`)
  - `opencode` (`~/.config/opencode/opencode.json`, `./opencode.json`)
  - `gemini` (`~/.gemini/settings.json`)
  - `claude-code` (`~/.claude/settings.json`)
  - `antigravity` / `cursor` (local config files if present)
- Implement env-var fallback (`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `ANTHROPIC_API_KEY`, `MISTRAL_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `GITHUB_TOKEN`/`GH_TOKEN`) mapped to curated model catalogs with tier metadata (`fast`, `balanced`, `reasoning`).
- Implement live OpenRouter model fetch (`https://openrouter.ai/api/v1/models` with a short timeout, injectable fetcher for tests, and curated fallback on network failure) whenever `OPENROUTER_API_KEY` or an OpenRouter provider is detected. Parse `context_length`, `pricing.prompt`, and capabilities (`supported_parameters` / `architecture.input_modalities` such as `tools`, `reasoning`, `vision`, `structured_outputs`), and sort models by a score correlating context window size with prompt pricing scale.
- Implement local runtime probing (Ollama `/api/tags` with a short timeout and injectable fetcher for tests) and custom OpenAI-compatible endpoints (`OPENAI_BASE_URL`, `LM_STUDIO_URL`).
- **Verification**: Unit tests in `src/utils/model-discovery.test.ts` covering target-config priority, env fallback, OpenRouter live fetch + offline fallback, local runtime mocking, and `checkedSources` reporting.

### 2. Model Adaptation & Resolution Layer (`src/utils/model-adaptation.ts`)
- Define `AgentModelTarget`, `ExportModelOverrides` (`lead` + `agents` map), and `ModelDiscoveryError`.
- Implement `autoAdaptModels(targets, discovery, format)` to preserve valid models and deterministically map unavailable/unset models by family/tier similarity and source priority (`target-config` > `env` > `local`).
- Implement `resolveModelsForExport(options)`:
  - Bypass for `system-prompt`.
  - Apply explicit `--model <id>` directly without failing on empty discovery.
  - Fail with `ModelDiscoveryError` (listing `checkedSources`) when zero models are discovered.
  - Trigger wizard in TTY when `--wizard` is set or any target model is unset/unavailable; otherwise auto-adapt silently.
- **Verification**: Unit tests in `src/utils/model-adaptation.test.ts` for tier matching, trigger logic, zero-provider errors, `--model` override, and source `agent.yaml` immutability.

### 3. Interactive Model Chooser Wizard (`src/utils/model-wizard.ts`)
- Build an `inquirer` + `chalk` wizard with an injectable prompt runner for testability:
  - Header summary showing target format, discovered providers with source badges (`[target-config]`, `[env]`, `[local]`), and agent statuses (`available`, `unavailable`, `unset`).
  - Multi-agent mode selector: apply one model to all agents, customize per-agent, or auto-adapt remaining.
  - Model chooser grouped/labeled by provider, source badge, context window, prompt pricing, and capability tags (`tools`, `reasoning`, `vision`, `structured_outputs`), with capability-based filtering, text search, custom model ID entry, and "keep original" option.
- **Verification**: Unit tests in `src/utils/model-wizard.test.ts` using mocked `inquirer` responses for single-agent, multi-agent bulk/per-agent, capability filtering, search/filter, custom entry, and keep-original paths.

### 4. Shared Adapter Override Threading (`src/adapters/shared.ts`, `src/adapters/*.ts`, `src/adapters/index.ts`)
- Add `ExportModelOverrides` type and helper `resolveEffectiveModel(manifest, overrides, agentKey?)` in `src/adapters/shared.ts`.
- Thread optional `modelOverrides?: ExportModelOverrides` into all 16 model-bearing adapters (`vibe`, `codex`, `opencode`, `gemini`, `claude-code`, `antigravity`, `cursor`, `openai`, `crewai`, `lyzr`, `github`, `copilot`, `kiro`, `gitclaw`, `openclaw`, `nanobot`) so lead and sub-agent models use resolved overrides when provided while preserving deterministic default behavior when omitted.
- Update the `vibe` adapter (`src/adapters/vibe.ts` / `src/adapters/vibe-install.ts`) so any OpenAI-compatible provider/API (OpenRouter, OpenAI, custom `api_base`, local OpenAI-compatible endpoints, or configured `[[providers]]`) can be targeted cleanly instead of restricting `vibe` to Mistral-only models.
- **Verification**: Existing adapter unit tests pass unchanged, plus targeted override assertions across adapters.

### 5. CLI Integration (`src/commands/export.ts`)
- Add `--wizard`, `--yes` / `--no-interactive`, and `-m, --model <id>` flags to `exportCommand`.
- Extract lead and sub-agent `AgentModelTarget`s from the source directory (read-only), invoke `resolveModelsForExport`, and pass `ExportModelOverrides` to the chosen adapter.
- Handle `ModelDiscoveryError` with clean error output and `process.exit(1)`.
- **Verification**: CLI integration tests in `src/commands/export-model-adaptation.test.ts` testing `opengap export` exit codes, error output on zero providers, `--model` override, `--no-interactive` auto-adaptation, and `system-prompt` bypass.

### 6. Build & Full Test Run
- Run `npm run build && npm test` and verify all new tests and existing suites pass (updating any existing CLI integration tests that previously invoked `opengap export` in a blank isolated `HOME` without env vars or `--model`).

## Risks & Open Questions
- **Existing CLI integration tests**: Tests in `src/adapters/codex.test.ts`, `src/adapters/antigravity.test.ts`, and `src/adapters/vibe.test.ts` that run `opengap export` as a subprocess in an isolated `HOME` with no API keys or target config will now hit the zero-provider error unless given a mock config, env var, or `--model` flag. These will be checked and updated during Step 5/6.
- **Local runtime latency**: Probing `http://127.0.0.1:11434/api/tags` (Ollama) must use a tight timeout (e.g., 300–400ms) and only run when needed or in parallel with config/env checks so `opengap export` stays snappy.
- **Interactive terminal testing**: Fact 5 (`inquirer` + `chalk` visual summary layout) is marked for manual verification; all wizard branching and selection logic will be unit-tested via an injected prompt runner.
