# OpenAI Codex CLI Adapter

Export guide for converting gitagent repositories to OpenAI Codex CLI format.

> **Export only:** The `codex` adapter (`src/adapters/codex.ts`) supports `opengap export` only (`opengap run --adapter codex` is not implemented; `opengap import --from codex` only reads legacy `AGENTS.md` + `codex.json` projects rather than `.toml` or `.codex-plugin/plugin.json` bundles).

## Overview

The Codex CLI adapter (`exportToCodexBundle`) automatically selects between **standalone** and **multi-agent plugin** output by scanning `agents/` for subdirectories that contain an `agent.yaml` manifest:

- **Standalone mode** (no `agents/*/` subdirectories with `agent.yaml`): Emits `<name>.toml`, `skills/` (copied `skills/` directories and converted `workflows/*.yaml`), and `AGENTS.md`. Omits `.codex-plugin/plugin.json`, `.mcp.json`, `hooks.json`, and `.agents/plugins/marketplace.json`.
- **Plugin mode** (one or more `agents/*/` subdirectories with `agent.yaml`): Emits `.codex-plugin/plugin.json`, `skills/` (copied `skills/` directories and converted `workflows/*.yaml`), optional `.mcp.json` and `hooks.json`, companion `.codex/agents/<agent>.toml` role files for the root agent and each sub-agent, and non-destructively upserts `.agents/plugins/marketplace.json`.

Agent, sub-agent, and workflow names are sanitized by `sanitizeCodexName` to lowercase `[a-z0-9-]` slugs (non-alphanumeric runs collapsed to `-`, leading/trailing hyphens stripped, empty names defaulting to `agent`, and prefixed with `a-` if the sanitized name does not begin with `[a-z]`).

## CLI Usage & Install Targets

Use `opengap export` with `-f codex` (or `--format codex`):

| Flag | Description | Default |
|------|-------------|---------|
| `-f, --format <format>` | Must be `codex` | *(required)* |
| `-d, --dir <dir>` | Source gitagent directory | `.` |
| `-o, --output <dir>` | Explicit output directory; overrides `--install` and default | — |
| `--install <scope>` | Install target: `workspace` or `global` (exits non-zero for other values) | — |

### Output Directory Resolution

Precedence order: `-o <dir>` → `--install workspace` / `--install global` → default `./<name>-codex/`.

**Standalone Target Paths** (`mode === 'standalone'`):

| Target Option | Agent TOML | Skills Directory | Instructions |
|---------------|------------|------------------|--------------|
| `-o <dir>` | `<dir>/<name>.toml` | `<dir>/skills/...` | `<dir>/AGENTS.md` |
| `--install workspace` | `<cwd>/.codex/agents/<name>.toml` | `<cwd>/.agents/skills/...` | `<cwd>/AGENTS.md` |
| `--install global` | `~/.codex/agents/<name>.toml` | `~/.agents/skills/...` | `~/.codex/AGENTS.md` |
| *(default)* | `./<name>-codex/<name>.toml` | `./<name>-codex/skills/...` | `./<name>-codex/AGENTS.md` |

**Plugin Target Paths** (`mode === 'plugin'`):

| Target Option | Plugin Root | Companion Agents | Marketplace (`source.path`) |
|---------------|-------------|------------------|-----------------------------|
| `-o <dir>` | `<dir>/` | `<dir>/.codex/agents/*.toml` | `<dir>/.agents/plugins/marketplace.json` (`"."`) |
| `--install workspace` | `<cwd>/.codex/plugins/<name>/` | `<cwd>/.codex/agents/*.toml` | `<cwd>/.agents/plugins/marketplace.json` (`"./.codex/plugins/<name>"`) |
| `--install global` | `~/.codex/plugins/<name>/` | `~/.codex/agents/*.toml` | `~/.agents/plugins/marketplace.json` (`"./.codex/plugins/<name>"`) |
| *(default)* | `./<name>-codex/` | `./<name>-codex/.codex/agents/*.toml` | `./<name>-codex/.agents/plugins/marketplace.json` (`"."`) |

### Examples

```bash
# Default export to ./<name>-codex/
opengap export -f codex -d ./my-agent

# Export to a custom directory
opengap export -f codex -d ./my-agent -o ./dist/codex

# Install into the current workspace
opengap export -f codex -d ./my-agent --install workspace

# Install globally under ~/
opengap export -f codex -d ./my-agent --install global
```

### Output Layout

**Standalone (`-o <dir>` or default `./<name>-codex/`):**
```text
<output-dir>/
├── <name>.toml
├── AGENTS.md
└── skills/                # if skills/*/SKILL.md or workflows/*.yaml exist
    ├── <skill>/
    │   └── SKILL.md
    └── <workflow>/
        └── SKILL.md
```

Under `--install workspace` or `--install global` in standalone mode, the agent TOML is written to `.codex/agents/<name>.toml`, skills are written to `.agents/skills/`, and `AGENTS.md` is placed at `<cwd>/AGENTS.md` (`workspace`) or `~/.codex/AGENTS.md` (`global`).

**Multi-Agent Plugin (`-o <dir>` or default `./<name>-codex/`):**
```text
<output-dir>/
├── .codex-plugin/
│   └── plugin.json
├── .mcp.json              # if mcp_servers or type: mcp tools exist
├── hooks.json             # if hooks/hooks.yaml defines enabled command/script hooks
├── skills/                # if skills/*/SKILL.md or workflows/*.yaml exist
│   ├── <skill>/
│   │   └── SKILL.md
│   └── <workflow>/
│       └── SKILL.md
├── .codex/
│   └── agents/
│       ├── <name>.toml
│       └── <subagent>.toml
└── .agents/
    └── plugins/
        └── marketplace.json
```

**Multi-Agent Plugin (`--install workspace` or `--install global`):**
```text
<root>/                    # <cwd> for workspace, ~ for global
├── .codex/
│   ├── agents/
│   │   ├── <name>.toml
│   │   └── <subagent>.toml
│   └── plugins/
│       └── <name>/        # plugin root (result.outputDir)
│           ├── .codex-plugin/
│           │   └── plugin.json
│           ├── .mcp.json  # if mcp_servers or type: mcp tools exist
│           ├── hooks.json # if hooks/hooks.yaml defines enabled command/script hooks
│           └── skills/    # if skills/*/SKILL.md or workflows/*.yaml exist
│               ├── <skill>/
│               │   └── SKILL.md
│               └── <workflow>/
│                   └── SKILL.md
└── .agents/
    └── plugins/
        └── marketplace.json
```

## Field & Artifact Mapping

| gitagent Source | Codex Target | Notes |
|-----------------|--------------|-------|
| `agent.yaml` | `<name>.toml`, `.codex-plugin/plugin.json`, `AGENTS.md`, `.mcp.json` | Maps `name`, `description`, `model.preferred`, and `compliance`; plugin mode also maps `version` (default `0.1.0`), `author`, and `mcp_servers` |
| `SOUL.md` + `PROMPT.md` + `RULES.md` + `DUTIES.md` + `compliance` | `developer_instructions` in `<agent>.toml` | Trimmed and concatenated in that order (followed by formatted `manifest.compliance`); falls back to `agent.yaml` `description` if all are empty/absent |
| `SOUL.md` + `RULES.md` + `DUTIES.md` + `skills/` + `tools/` + `knowledge/` + `compliance` | `AGENTS.md` | **Standalone mode only**; includes full inline `skills/*/SKILL.md`, `tools/*.yaml` schemas, and `always_load` docs from `knowledge/index.yaml` |
| `skills/` | `skills/<skill>/` (or `.agents/skills/<skill>/` on standalone `--install`) | Recursively copies each `skills/<skill>/` directory that contains `SKILL.md` (including `references/`, `scripts/`, etc.) |
| `workflows/*.yaml` | `skills/<workflow>/SKILL.md` | Supports `.yaml` and `.yml`; converts `name`, `description`, `triggers`, and `steps` (map or array) into a Codex skill invokable via `$<workflow>`; skipped if sanitized name collides with `skills/` or an earlier workflow |
| `mcp_servers` + `tools/*.yaml` (`type: mcp`) | `.mcp.json` → `mcpServers` | **Plugin mode only**; merges `agent.yaml` `mcp_servers` with `tools/*.yaml` (`.yaml`/`.yml`) where `type: mcp` (`tools/*.yaml` overrides matching names); emits `stdio` or `streamable-http` |
| `hooks/hooks.yaml` | `hooks.json` → `hooks` | **Plugin mode only**; maps enabled `hooks:` entries with `command` or `script` to `PreToolUse`, `PostToolUse`, `SessionStart`, `UserPromptSubmit`, or `Stop` |
| `agents/*/` | `.codex/agents/<agent>.toml` | Subdirectories containing `agent.yaml` enable plugin mode and emit companion `.codex/agents/<agent>.toml` role files for the root agent and each sub-agent (sorted by sanitized name) |
| *(plugin metadata)* | `.agents/plugins/marketplace.json` | **Plugin mode only**; non-destructively upserts `{ name, source: { source: "local", path } }` without clobbering existing marketplace entries |

## Schema & Artifact Details

### Agent Role TOML (`<name>.toml`, `.codex/agents/<agent>.toml`)

Root and sub-agent TOML files serialize `name`, `description`, optional `model`, and multi-line `developer_instructions`:

```toml
name = "orchestrator"
description = "Coordinates specialized sub-agents"
model = "gpt-5-codex"
developer_instructions = """
# Orchestrator

Delegate tasks cleanly.

# Rules

Always verify outputs.
"""
```

- **Model fallback**: Root agents emit `model` when `model.preferred` is set in `agent.yaml`. Sub-agents use their own `model.preferred` and fall back to the root agent's `model.preferred`.
- **Sub-agent instructions**: Each sub-agent builds `developer_instructions` from its own `agents/<subagent>/` directory (`SOUL.md`, `PROMPT.md`, `RULES.md`, `DUTIES.md`, and `compliance`, falling back to its `description`).
- **TOML escaping**: `developer_instructions` normalizes `\r\n` to `\n`, escapes `\` as `\\`, and escapes `"""` as `""\"`.

### Workflow Skills (`skills/<workflow>/SKILL.md`)

Workflow files under `workflows/*.yaml` (or `.yml`) are converted into `SKILL.md` files so they can be invoked directly as `$<workflow>` in Codex:

- Frontmatter sets `name` (sanitized) and `description` (defaults to `Workflow: <name>`).
- Body renders `# <Display Name>`, the workflow description, optional `## Triggers`, and optional `## Steps` (including `agent`, `depends_on`, `conditions`, `outputs`, and `prompt` for each step).
- Collision handling: workflows are processed in alphabetical filename order after `skills/`; if the sanitized workflow name matches an existing `skills/<name>/` directory or an earlier workflow, the colliding workflow is skipped.

### `.codex-plugin/plugin.json` (Plugin Mode Only)

```json
{
  "name": "orchestrator",
  "version": "0.1.0",
  "description": "Coordinates specialized sub-agents",
  "author": "Syncopated",
  "skills": "./skills/",
  "mcpServers": "./.mcp.json",
  "hooks": "./hooks.json"
}
```

- `version` defaults to `"0.1.0"` when unset in `agent.yaml`.
- `author` is omitted when unset in `agent.yaml`.
- `skills`, `mcpServers`, and `hooks` are included only when the corresponding artifacts (`skills/`, `.mcp.json`, `hooks.json`) are generated.

### `.mcp.json` (Plugin Mode Only)

Combines `agent.yaml` `mcp_servers` and `tools/*.yaml` (or `.yml`) entries with `type: mcp`. Server names from `tools/*.yaml` default to `tool.name` or the filename stem, and `tools/*.yaml` overrides matching names from `agent.yaml`:

```json
{
  "mcpServers": {
    "github": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-github"
      ],
      "type": "stdio"
    },
    "docs": {
      "type": "streamable-http",
      "url": "https://docs.example.com/mcp"
    }
  }
}
```

- `stdio` entries preserve `command`, optional `args`, and optional `env`.
- `streamable-http` entries preserve `url`, optional `headers`, and optional `env`.
- Non-MCP tools (`type !== 'mcp'`) in `tools/*.yaml` are ignored.

### `hooks.json` & Event Mapping (Plugin Mode Only)

Each entry under `hooks:` in `hooks/hooks.yaml` that is not disabled (`enabled !== false`) and defines `command` or `script` is grouped by Codex event under `hooks`. `matcher` defaults to `".*"`, and `timeout` is forwarded if defined.

#### Event Name Mapping

| gitagent `hooks.yaml` Event | Codex `hooks.json` Event | Notes |
|-----------------------------|--------------------------|-------|
| `pre_tool_use` / `PreToolUse` | `PreToolUse` | Default when `event` is omitted or unrecognized |
| `post_tool_use` / `PostToolUse` | `PostToolUse` | Runs after tool execution |
| `session_start` / `SessionStart` | `SessionStart` | Runs at session initialization |
| `user_prompt_submit` / `UserPromptSubmit` | `UserPromptSubmit` | Runs on user prompt submission |
| `stop` / `Stop` | `Stop` | Runs on agent/session stop |

#### Example

**`hooks/hooks.yaml`:**
```yaml
hooks:
  - name: guard-bash
    event: pre_tool_use
    matcher: Bash
    command: ./scripts/guard.sh
    timeout: 15
```

**`hooks.json`:**
```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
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

### `.agents/plugins/marketplace.json` (Plugin Mode Only)

Plugin exports perform a non-destructive upsert into `.agents/plugins/marketplace.json`:

```json
{
  "name": "opengap-local",
  "plugins": [
    {
      "name": "orchestrator",
      "source": {
        "source": "local",
        "path": "./.codex/plugins/orchestrator"
      }
    }
  ]
}
```

- If `marketplace.json` already exists and parses cleanly, existing top-level fields (including `name`, defaulting to `"opengap-local"` if missing/empty) and unrelated `plugins` entries are preserved.
- An existing entry matching `name` is updated in place; otherwise a new entry is appended. Malformed existing JSON falls back to a fresh `"opengap-local"` marketplace structure.
- `source.path` is `"."` for `-o <dir>` and default `./<name>-codex/` exports, and `"./.codex/plugins/<name>"` for `--install workspace` and `--install global`.

## Programmatic API

`src/adapters/codex.ts` (re-exported from `src/adapters/index.ts`) provides the directory-based bundle exporter along with legacy string/object helpers retained for backward compatibility:

```ts
import {
  exportToCodexBundle,
  exportToCodex,
  exportToCodexString,
} from './src/adapters/index.js';

const bundle = exportToCodexBundle('./my-agent', {
  install: 'workspace', // or outputDir: './dist/codex'
});
// bundle -> { mode: 'standalone' | 'plugin', agentName, outputDir, files }
```

- **`exportToCodexBundle(dir: string, options?: CodexExportOptions): CodexExportResult`**: Writes the standalone or plugin bundle to disk. `options` accepts `outputDir?: string`, `install?: 'workspace' | 'global'`, `cwd?: string`, and `homeDir?: string`; returns `{ mode, agentName, outputDir, files }` where `files` is a sorted list of written paths relative to `outputDir`.
- **`exportToCodex(dir: string): CodexExport`** *(legacy)*: Returns `{ instructions, config }` in memory (`AGENTS.md` markdown and legacy `codex.json` object with `model`, non-OpenAI `provider` inference, and `mcpServers`).
- **`exportToCodexString(dir: string): string`** *(legacy)*: Serializes `exportToCodex(dir)` into `# === AGENTS.md ===` and `# === codex.json ===` text sections.

## Scope & Limitations

- **Export only**: `opengap run --adapter codex` is not supported, and `opengap import --from codex` only imports legacy `AGENTS.md` + `codex.json` directories rather than `.toml` or `.codex-plugin/plugin.json` bundles.
- **Plugin-gated artifacts**: `.codex-plugin/plugin.json`, `.mcp.json`, `hooks.json`, and `.agents/plugins/marketplace.json` are generated only when `agents/*/` subdirectories with `agent.yaml` are present.
- **Standalone vs. plugin extras**: `AGENTS.md` (with inline `tools/*.yaml` schemas and `knowledge/index.yaml` `always_load` documents) is emitted in standalone mode only; in plugin mode, `AGENTS.md`, `knowledge/`, `memory/`, `examples/`, and non-MCP `tools/*.yaml` entries (`type !== 'mcp'`) are not exported.
- **Workflow collisions & disabled hooks**: Workflows whose sanitized names match an existing `skills/` directory (or earlier workflow) are skipped, and hook entries with `enabled: false` or without `command`/`script` are omitted from `hooks.json`.
