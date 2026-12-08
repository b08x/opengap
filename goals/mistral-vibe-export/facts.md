# Accepted facts

- Running `opengap export -f vibe -d <repo>` installs a native Vibe export in the user's Vibe home and reports the selected format and destination.
- A repository containing only a lead agent, instructions, and optional child agents exports standalone TOML configs under `~/.vibe/agents/` and matching Markdown under `~/.vibe/prompts/`. Child agents alone do not trigger plugin export.
- Each standalone config references its prompt by filename stem through `system_prompt_id`. Child agents declare `agent_type = "subagent"`. The lead is selectable with `vibe --agent <name>`.
- A repository with at least one exportable plugin contribution, such as a skill or MCP server, produces `~/.vibe/plugins/<name>/plugin.json` and its native component files. Empty directories and content that cannot be translated do not trigger plugin export.
- For a plugin export, the lead retains its standalone config and prompt. Bundled child agents use Vibe's plugin subagent schema inside `ai.mistral.vibe/agents/`, with the Vibe extension declared in the plugin manifest.
- `opengap export -f vibe -o FILE` still writes the existing single-file bundle and leaves the Vibe home untouched.
- Repeating an export with identical files succeeds. If any planned destination contains different content, the exporter lists the conflicts and writes nothing until the user explicitly requests overwrite.
