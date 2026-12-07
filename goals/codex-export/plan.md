# Plan: Codex Standalone & Plugin Export

## Solution Approach

Extend [src/adapters/codex.ts](file:///home/b08x/WorkspaceV3/Syncopated/opengap/src/adapters/codex.ts) with a directory-based exporter (`exportToCodexBundle`) modeled on [src/adapters/antigravity.ts](file:///home/b08x/WorkspaceV3/Syncopated/opengap/src/adapters/antigravity.ts) and aligned with the latest `/openai/codex` schemas:

- **Single-agent repositories** (no `agents/` subdirectories) export in `standalone` mode:
  - Custom agent role TOML (`<name>.toml`) with `name`, `description`, `developer_instructions`, and optional `model`
  - Skills (`SKILL.md` directories) copied from `skills/` plus converted `workflows/*.yaml` skills
  - Root `AGENTS.md`
- **Multi-agent repositories** (`agents/` subdirectories present) export in `plugin` mode:
  - Codex plugin bundle: `.codex-plugin/plugin.json`, `skills/<name>/SKILL.md` (including workflow skills), `.mcp.json` (when MCP servers/tools exist), and `hooks.json` (when `hooks/hooks.yaml` exists)
  - Companion `.codex/agents/<agent>.toml` role files for the root agent and every sub-agent (since Codex plugins do not natively bundle `[agents]` role definitions)
  - Local marketplace registration in `.agents/plugins/marketplace.json` (preserving any existing unrelated entries)
- **Programmatic backward compatibility**: Retain `exportToCodex()` and `exportToCodexString()` in [src/adapters/codex.ts](file:///home/b08x/WorkspaceV3/Syncopated/opengap/src/adapters/codex.ts) so existing callers and tests remain intact.

## Ordered Steps

1. **Implement Codex directory exporter in [src/adapters/codex.ts](file:///home/b08x/WorkspaceV3/Syncopated/opengap/src/adapters/codex.ts)**
   - Define `CodexInstallScope` (`'workspace' | 'global'`), `CodexExportMode` (`'standalone' | 'plugin'`), `CodexExportOptions`, and `CodexExportResult`.
   - Implement sub-agent discovery (`agents/*/agent.yaml`), workflow-to-skill conversion (`workflows/*.yaml` -> `skills/<name>/SKILL.md`), TOML agent role serialization (`name`, `description`, `model`, `developer_instructions`), `.codex-plugin/plugin.json` manifest generation, `.mcp.json` (`AgentPluginMcpFile` schema), `hooks.json` (`MatcherGroup` schema), and `.agents/plugins/marketplace.json` upsert logic.
   - Implement target path resolution for `-o <dir>`, `--install workspace` (`<cwd>/.codex/...` and `<cwd>/.agents/...`), `--install global` (`~/.codex/...` and `~/.agents/...`), and default output directory.
   - Keep `exportToCodex()` and `exportToCodexString()` intact.
   - **Verification:** `npm run build` compiles with zero TypeScript errors.

2. **Export new Codex symbols in [src/adapters/index.ts](file:///home/b08x/WorkspaceV3/Syncopated/opengap/src/adapters/index.ts) and wire CLI in [src/commands/export.ts](file:///home/b08x/WorkspaceV3/Syncopated/opengap/src/commands/export.ts)**
   - Re-export `exportToCodexBundle` and its types from `src/adapters/index.ts`.
   - Update `case 'codex':` in `src/commands/export.ts` to validate `--install` (`workspace` | `global`), invoke `exportToCodexBundle`, and print the exported mode, output directory, and written file list (matching `case 'antigravity':`).
   - **Verification:** `node dist/index.js export --help` shows `--install` supporting `codex`, and invalid `--install` exits with code 1.

3. **Add unit and CLI integration tests in [src/adapters/codex.test.ts](file:///home/b08x/WorkspaceV3/Syncopated/opengap/src/adapters/codex.test.ts)**
   - Preserve existing `exportToCodex` and `exportToCodexString` test suites.
   - Add tests for standalone export (agent TOML, skills, workflow-to-skill conversion, `AGENTS.md`, no `plugin.json`).
   - Add tests for multi-agent plugin export (`.codex-plugin/plugin.json`, `skills/`, `.mcp.json`, `hooks.json`, `.codex/agents/*.toml`, `.agents/plugins/marketplace.json` creation and non-destructive merge).
   - Add tests for `--install workspace` and `--install global` path resolution and CLI invocation (`opengap export -f codex` with `-o`, `--install`, and invalid `--install`).
   - **Verification:** `npm run build && npm test` passes with 0 failures.

## Risks & Open Questions

- **TOML escaping:** `developer_instructions` in `agents/*.toml` can contain markdown triple backticks or quotes; the TOML serializer must safely escape triple-double-quotes (`"""`) or fall back to basic string escaping.
- **`-o <dir>` layout in plugin mode:** When `-o <dir>` is used without `--install`, placing `.codex/agents/*.toml` and `.agents/plugins/marketplace.json` inside `<dir>` keeps all output self-contained within `-o` without writing outside the user-specified directory.
