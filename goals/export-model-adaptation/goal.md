# Goal: Export Model Provider Adaptation & Interactive Wizard

Enhance `opengap export` so that exported agent configurations (lead and sub-agents) are automatically adapted to use available model providers and models discovered from target harness configs, API key environment variables (including live OpenRouter model fetching ranked by context-window/prompt-price value and capabilities), and local runtimes. Provide a rich `inquirer` + `chalk` interactive model chooser wizard in TTY sessions when needed or requested, deterministic auto-adaptation in non-interactive mode, and an actionable error when zero providers are discovered.

## Shared Understanding

- Accepted outcomes and verification requirements: [facts.md](./facts.md) (and [facts.meta.json](./facts.meta.json))
- Execution plan: [plan.md](./plan.md)

## Done Condition

- All accepted facts in [facts.md](./facts.md) are implemented according to [plan.md](./plan.md).
- `npm run build` succeeds cleanly.
- All automated verification tests (including `model-discovery.test.ts`, `model-adaptation.test.ts`, `model-wizard.test.ts`, `export-model-adaptation.test.ts`, and existing adapter/CLI suites) pass.
- Source `agent.yaml` files remain untouched during export.
