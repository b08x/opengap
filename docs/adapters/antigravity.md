# Antigravity CLI Adapter

Export guide for converting gitagent repositories to Antigravity CLI format.

> **Export only:** The `antigravity` adapter supports `opengap export` only (`import` and `run` are not implemented).

## Overview

The Antigravity CLI adapter (`exportToAntigravity`) automatically selects between **standalone** and **multi-agent plugin** output by scanning `agents/` for subdirectories that contain an `agent.yaml` manifest:

- **Standalone mode** (no `agents/*/` subdirectories with `agent.yaml`): Emits `agents/<name>.md` along with any `skills/`, `rules/<name>.md`, and `commands/` files. Omits `plugin.json`, `mcp_config.json`, `hooks.json`, and `rules/duties.md`.
- **Plugin mode** (one or more `agents/*/` subdirectories with `agent.yaml`): Emits all standalone artifacts plus `agents/<subagent>.md` for each sub-agent, `rules/duties.md` (when `DUTIES.md` is non-empty), `plugin.json`, and optional `mcp_config.json` and `hooks.json`.

Agent and workflow names are sanitized to lowercase `[a-z0-9-]` slugs (collapsed hyphens, empty defaulting to `agent`, and prefixed with `a-` if the sanitized name does not begin with `[a-z]`).

## CLI Usage & Install Targets

Use `opengap export` with `-f antigravity` (or `--format antigravity`):

| Flag | Description | Default |
|------|-------------|---------|
| `-f, --format <format>` | Must be `antigravity` | *(required)* |
| `-d, --dir <dir>` | Source gitagent directory | `.` |
| `-o, --output <dir>` | Explicit output directory; overrides `--install` and default | — |
| `--install <scope>` | Install target: `workspace` or `global` | — |

### Output Directory Resolution

Precedence order: `-o <dir>` → `--install workspace` / `--install global` → default `./<name>-antigravity/`.

| Target Option | Standalone Output Path | Multi-Agent Plugin Output Path | Notes |
|---------------|------------------------|--------------------------------|-------|
| `-o <dir>` | `<dir>` | `<dir>` | Resolved relative to cwd; overrides `--install` |
| `--install workspace` | `.agents/` | `.agents/plugins/<name>/` | Relative to current working directory |
| `--install global` | `~/.gemini/config/` | `~/.gemini/config/plugins/<name>/` | Relative to user home directory |
| *(default)* | `./<name>-antigravity/` | `./<name>-antigravity/` | Used when neither `-o` nor `--install` is set |

### Examples

```bash
# Default export to ./<name>-antigravity/
opengap export -f antigravity -d ./my-agent

# Export to a custom directory
opengap export -f antigravity -d ./my-agent -o ./dist/antigravity

# Install into the current workspace (.agents/ or .agents/plugins/<name>/)
opengap export -f antigravity -d ./my-agent --install workspace

# Install globally (~/.gemini/config/ or ~/.gemini/config/plugins/<name>/)
opengap export -f antigravity -d ./my-agent --install global
```

### Output Layout

**Standalone:**
```text
<output-dir>/
├── agents/
│   └── <name>.md
├── commands/              # if workflows/*.yaml exist
│   └── <workflow>.md
├── rules/                 # if RULES.md or compliance constraints exist
│   └── <name>.md
└── skills/                # if skills/<skill>/SKILL.md exist
    └── <skill>/
        └── SKILL.md
```

**Multi-Agent Plugin:**
```text
<output-dir>/
├── plugin.json
├── mcp_config.json        # if mcp_servers or type: mcp tools exist
├── hooks.json             # if hooks/hooks.yaml defines command/script hooks
├── agents/
│   ├── <name>.md
│   └── <subagent>.md
├── commands/              # if workflows/*.yaml exist
│   └── <workflow>.md
├── rules/
│   ├── <name>.md          # if RULES.md or compliance constraints exist
│   └── duties.md          # if DUTIES.md is non-empty
└── skills/                # if skills/<skill>/SKILL.md exist
    └── <skill>/
        └── SKILL.md
```

## Field & Artifact Mapping

| gitagent Source | Antigravity Target | Notes |
|-----------------|-------------------|-------|
| `agent.yaml` | `agents/<name>.md` frontmatter, `plugin.json`, `rules/<name>.md`, `mcp_config.json` | Maps `name`, `description`, `model.preferred`, `skills`, and `compliance`; plugin mode also maps `version` (default `0.1.0`), `author`, and `mcp_servers` |
| `agent.yaml` `tools` + `tools/*.yaml` | `agents/<name>.md` body (`## Tools` section) | Each agent's markdown body includes the definitions (name, description, `input_schema`) of the tools its own manifest declares; tool docs are resolved by yaml `name` or file base name, and declared tools without a `tools/*.yaml` document are skipped |
| `SOUL.md` + `PROMPT.md` | `agents/<name>.md` body (`# System Prompt`) | Trimmed and concatenated; falls back to `agent.yaml` `description` if both are empty/absent |
| `RULES.md` + `compliance` | `rules/<name>.md` | Combines root `RULES.md` and formatted `manifest.compliance` constraints; omitted if both are empty |
| `DUTIES.md` | `rules/duties.md` | Emitted in **plugin mode only** when `DUTIES.md` is non-empty; ignored in standalone mode |
| `skills/` | `skills/<skill>/` | Recursively copies each `skills/<skill>/` directory that contains `SKILL.md` (including `references/`, `scripts/`, etc.) |
| `workflows/*.yaml` | `commands/<workflow>.md` | Supports `.yaml` and `.yml`; converts `name`, `description`, `triggers`, and `steps` (map or array) |
| `mcp_servers` + `tools/*.yaml` (`type: mcp`) | `mcp_config.json` → `mcpServers` | **Plugin mode only**; merges `agent.yaml` `mcp_servers` with `tools/*.yaml` where `type: mcp` (`tools/*.yaml` overrides matching names) |
| `hooks/hooks.yaml` | `hooks.json` | **Plugin mode only**; maps `hooks:` array entries with `command` or `script` to Antigravity hook events |
| `agents/*/` | `agents/<subagent>.md` + plugin manifest | Subdirectories containing `agent.yaml` enable plugin mode, add sub-agent files, and populate `agents:` in root frontmatter and `plugin.json` |

## Frontmatter & Schema Details

### Agent Markdown (`agents/<name>.md`, `agents/<subagent>.md`)

Root agents set `mainAgent: true` and `subagent: false`; sub-agents set `mainAgent: false` and `subagent: true`. Skills and rules use relative paths (`../skills/<skill>` and `../rules/<rule>.md`) from `agents/`:

```markdown
---
name: team-orchestrator
description: Multi-agent orchestrator
mainAgent: true
subagent: false
model: inherit
skills:
  - ../skills/planning
rules:
  - ../rules/team-orchestrator.md
  - ../rules/duties.md
agents:
  - builder
  - planner
---

# System Prompt

<SOUL.md content>

<PROMPT.md content>
```

**Root vs. Sub-Agent Rules:**
- **Skills**: Root uses `agent.yaml` `skills` filtered to existing `skills/<skill>/SKILL.md` directories (falling back to all available skills if none are specified or matched). Sub-agents include only skills explicitly listed in their own `agent.yaml` that exist under root `skills/` (no fallback).
- **Model selection** — Subagents fall back to the lead's selection when they have no model of their own. The adapter preserves `inherit`, `flash_lite`, `flash`, and `pro`. It maps other nonempty values, including provider IDs and display names, to `inherit` so the CLI can load the agent. If no model resolves, it omits the field. To pin a specific model for agents using `inherit`, choose an ID from `agy models` and start the session with `agy --model <id>`.
- **Rules**: Both root and sub-agent frontmatter reference every emitted file in `rules/` (`../rules/<name>.md`, `../rules/duties.md`). If a sub-agent has `agents/<subagent>/RULES.md`, it is appended to that sub-agent's markdown body under `## Agent Rules`.
- **Sub-agent list**: `agents:` is emitted only on the root agent in plugin mode, sorted alphabetically by sanitized sub-agent name.

### Rules & Workflow Commands (`rules/*.md`, `commands/*.md`)

- **`rules/<name>.md`** and **`rules/duties.md`** include a minimal YAML frontmatter `description`:
  ```markdown
  ---
  description: Rules and compliance constraints for solo-helper
  ---
  ```
- **`commands/<workflow>.md`** includes `name`, `description` (defaults to `Workflow: <name>`), and optional `triggers` in frontmatter, followed by `# <Display Name>`, `## Triggers`, and `## Steps` (rendering `agent`, `depends_on`, `conditions`, `outputs`, and `prompt` for each step).

### `plugin.json` (Plugin Mode Only)

```json
{
  "$schema": "https://antigravity.google/schemas/v1/plugin.json",
  "name": "team-orchestrator",
  "displayName": "Team Orchestrator",
  "version": "1.0.0",
  "description": "Multi-agent orchestrator",
  "author": "OpenGAP",
  "skills": [
    "skills/planning"
  ],
  "agents": [
    "agents/team-orchestrator.md",
    "agents/builder.md",
    "agents/planner.md"
  ]
}
```

- `author` is omitted when unset in `agent.yaml`.
- `skills` is omitted when no skills with `SKILL.md` exist.
- `agents` always lists the root agent first, followed by sorted sub-agents.

### `mcp_config.json` (Plugin Mode Only)

Combines `agent.yaml` `mcp_servers` and `tools/*.yaml` (or `.yml`) entries with `type: mcp`. Server names default to `tool.name` or the YAML filename stem; stdio (`command`, optional `args`) and HTTP (`url`, optional `headers`) transports plus `env` are preserved:

```json
{
  "mcpServers": {
    "inline-srv": {
      "command": "node",
      "args": ["server.js"]
    },
    "catalog-mcp": {
      "command": "uv",
      "args": ["run", "python", "-m", "catalog.mcp"]
    }
  }
}
```

Non-MCP tools (`type !== 'mcp'`) in `tools/*.yaml` are ignored.

### `hooks.json` & Event Mapping (Plugin Mode Only)

Each entry in `hooks/hooks.yaml` under `hooks:` that defines `command` or `script` is emitted under its `name` (defaulting to `hook-1`, `hook-2`, ...). `matcher` defaults to `".*"`, `timeout` is forwarded if set, and `enabled: false` is included when explicitly disabled.

#### Event Name Mapping

| gitagent `hooks.yaml` Event | Antigravity `hooks.json` Event | Notes |
|-----------------------------|--------------------------------|-------|
| `pre_tool_use` / `PreToolUse` | `PreToolUse` | Default when `event` is omitted or unrecognized |
| `post_tool_use` / `PostToolUse` | `PostToolUse` | Runs after tool execution |
| `pre_invocation` / `PreInvocation` | `PreInvocation` | Runs before agent invocation |
| `post_invocation` / `PostInvocation` | `PostInvocation` | Runs after agent invocation |
| `session_start` / `SessionStart` | `SessionStart` | Runs at session initialization |
| `stop` / `Stop` | `Stop` | Runs on agent/session stop |

#### Example

**`hooks/hooks.yaml`:**
```yaml
hooks:
  - name: pre-bash-guard
    event: pre_tool_use
    matcher: run_command
    command: ./scripts/guard.sh
    timeout: 15
```

**`hooks.json`:**
```json
{
  "pre-bash-guard": {
    "PreToolUse": [
      {
        "matcher": "run_command",
        "hooks": [
          {
            "type": "command",
            "command": "./scripts/guard.sh",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

## Scope & Limitations

- **Export only**: `opengap import --from antigravity` and `opengap run --adapter antigravity` are not supported.
- **Plugin-gated artifacts**: `plugin.json`, `mcp_config.json`, `hooks.json`, and `rules/duties.md` are generated only when `agents/*/` subdirectories with `agent.yaml` are present.
- **Non-MCP tools & unmapped directories**: Non-MCP entries in `tools/*.yaml` (`type !== 'mcp'`), as well as `knowledge/`, `memory/`, `examples/`, and `AGENTS.md`, are not exported.
