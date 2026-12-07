# Facts

- Single-agent OpenGAP repositories (no agents/ subdirectories) export in standalone mode, emitting a Codex custom agent TOML (<name>.toml with name, description, developer_instructions, and optional model), SKILL.md skill directories, and AGENTS.md.
- Multi-agent OpenGAP repositories (agents/ subdirectories present) export in plugin mode, emitting .codex-plugin/plugin.json, skills/<name>/SKILL.md, .mcp.json (when MCP servers exist), and hooks.json (when hooks/hooks.yaml exists), plus .codex/agents/<agent>.toml role files for the root agent and each sub-agent.
- OpenGAP workflows/*.yaml files are exported as Codex skills (skills/<workflow-name>/SKILL.md) so they are invokable via $<workflow-name> in Codex.
- The CLI command `opengap export -f codex` uses the directory-based exporter, supports `-o <dir>` and `--install workspace|global`, and exits non-zero with an error message on invalid `--install` values.
- `--install workspace` writes standalone artifacts to <cwd>/.codex/agents/ and <cwd>/.agents/skills/ (and plugin bundles to <cwd>/.codex/plugins/<name>/ + <cwd>/.codex/agents/), while `--install global` writes to ~/.codex/ and ~/.agents/ respectively.
- In plugin mode, the exporter creates or updates .agents/plugins/marketplace.json with a local source entry pointing to the exported plugin directory without overwriting unrelated existing marketplace entries.
- All new and updated Codex export behavior is covered by automated tests in src/adapters/codex.test.ts, and `npm run build && npm test` passes.
