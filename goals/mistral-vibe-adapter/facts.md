# Facts

- src/adapters/vibe.ts implements exportToVibe and exportToVibeString, generating AGENTS.md, .vibe/config.toml, .vibe/mcp.json, .vibe/agents/<name>.toml, and .vibe/skills/.
- commands/export.ts supports -f vibe / --format vibe, serializing the agent into Mistral Vibe artifacts or writing to an output file.
- GitAgent subagents are exported to .vibe/agents/<name>.toml adhering to Mistral Vibe schemaVersion=1 and agentType='subagent', with support for optional plugin manifest packaging.
- Agent skills are synced into .vibe/skills/<name>/SKILL.md preserving Agent Skills frontmatter and instructions.
- MCP server definitions in agent.yaml are serialized to .vibe/mcp.json with standard mcpServers object, and documented with tool guidelines in AGENTS.md.
- .vibe/config.toml is populated with default_agent, skill_paths, enabled_skills, and model settings derived from agent.yaml.
- src/runners/vibe.ts implements runWithVibe, preparing an isolated temporary workspace containing AGENTS.md, .vibe configuration, agents, skills, and copied hooks.
- runWithVibe maps GitAgent compliance supervision (none -> --auto-approve, conditional/advisory -> --smart-approve, always -> default prompts) and honors CLI override flags.
- commands/run.ts supports -a vibe, locating the vibe binary and executing interactive sessions or headless prompts via -p.
- detectAdapter in src/runners/git.ts auto-detects 'vibe' when preferred model begins with mistral/codestral or when a .vibe directory exists in the repo.
- commands/import.ts supports --from vibe, reconstructing agent.yaml, skills/, and subagents from a source .vibe workspace.
- docs/adapters/vibe.md documents configuration, usage, and lossy translations, accompanied by unit tests covering export, runner, detection, and import.
