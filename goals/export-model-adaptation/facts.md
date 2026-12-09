# Facts

- Provider discovery checks the target harness config file first (e.g., ~/.vibe/config.toml, ~/.codex/config.toml, ~/.config/opencode/opencode.json, ~/.gemini/settings.json, ~/.claude/settings.json, Antigravity/Cursor configs) and supplements with API key environment variables and local runtimes (e.g., Ollama).
- When zero available providers or models are discovered and no explicit --model override is provided, `opengap export` (for model-bearing formats) fails with a non-zero exit code and a clear error listing the checked config paths, environment variables, and local endpoints.
- In non-interactive mode (non-TTY, --no-interactive, or --yes), `opengap export` automatically adapts each exported agent's model (lead and sub-agents) to a deterministic best-match available provider/model without prompting.
- In an interactive TTY, `opengap export` launches the model chooser wizard whenever --wizard is passed OR when any exported agent's configured model is unset or unavailable in the discovered providers.
- The interactive wizard uses `inquirer` and `chalk` to display a summary of the target format, discovered providers with source badges, and agents needing adaptation.
- For multi-agent exports (lead + sub-agents), the wizard lets the user choose between applying one model to all agents, customizing per-agent, or auto-adapting remaining agents.
- The wizard presents available models grouped/labeled by provider and source, supports filtering/searching or entering a custom model ID, and allows keeping the original model when desired.
- All model-bearing export formats (excluding `system-prompt`) receive the resolved model/provider overrides through a shared adaptation layer, while pure `exportTo*` adapter functions remain deterministic when called programmatically.
- Model adaptation only modifies the exported output artifacts and never mutates the source `agent.yaml` files.
- `opengap export` supports `--wizard`, `--no-interactive` / `--yes`, and `--model <id>` CLI flags to control wizard triggering and explicit overrides.
