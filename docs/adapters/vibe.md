# Mistral Vibe Adapter

First-class support for [Mistral Vibe](https://github.com/mistralai/vibe) in gitagent (OpenGAP): export a gitagent to a native Vibe workspace, run it through the `vibe` CLI, auto-detect Vibe projects, and import `.vibe` workspaces back into portable `agent.yaml` definitions.

## Overview

The Vibe adapter produces a complete workspace the `vibe` CLI understands:

| File | Purpose |
|------|---------|
| `AGENTS.md` | Full instruction context: identity, `SOUL.md`, `RULES.md`, `DUTIES.md`, skills, tools, knowledge, compliance constraints, MCP tool docs |
| `.vibe/config.toml` | `default_agent`, `skill_paths`, `enabled_skills`, and `[model]` settings |
| `.vibe/mcp.json` | Standard `{"mcpServers": {...}}` configuration |
| `.vibe/agents/<name>.toml` | Subagent definitions (`schemaVersion = 1`, `agentType = "subagent"`) |
| `.vibe/skills/<name>/` | Copied skill directories (frontmatter preserved) |

## Installation

The runner needs the `vibe` binary:

```bash
npm install -g @mistralai/vibe
```

See the [Mistral Vibe docs](https://github.com/mistralai/vibe) for other installation methods. gitagent resolves the binary by looking on your `PATH` first, then falls back to `~/.local/bin/vibe` and the npm global prefix bin directory (`npm prefix -g`/bin).

## Export

```bash
opengap export -f vibe -d ./my-agent              # installs native layout into $VIBE_HOME (~/.vibe)
opengap export -f vibe -d ./my-agent --force      # overwrites differing files in $VIBE_HOME
opengap export -f vibe -d ./my-agent -o vibe.md   # writes legacy workspace bundle without touching $VIBE_HOME
```

### Native Vibe home layouts

Without `-o`, `opengap export -f vibe` inspects the repository and installs into `$VIBE_HOME` (or `~/.vibe` when `VIBE_HOME` is unset):

1. **Standalone layout** — used when the repository contains only a lead agent, instructions (`SOUL.md`, `RULES.md`, `DUTIES.md`, `always_load` knowledge, tool docs), and optional child agents (`agents.<name>`):
   - `agents/<lead>.toml` (`display_name`, `description`, `system_prompt_id = "<lead>"`, `active_model`)
   - `prompts/<lead>.md` (assembled lead instructions)
   - `agents/<child>.toml` (`agent_type = "subagent"`, `display_name`, `description`, `system_prompt_id = "<child>"`, `active_model`)
   - `prompts/<child>.md` (child instructions + delegation triggers as descriptive text)
   - Launch the lead directly with `vibe --agent <lead>`.
   - **Model assignment:** Native Vibe models (`mistral-medium-3.5`, `mistral-vibe-cli-latest`, `mistral-large-4-0`, `mistral-vibe-*`, `devstral*`) are preserved; absent or non-Vibe `model.preferred` values (e.g. `claude-*`, `gpt-*`, `mistral-large-latest`) map to `mistral-medium-3.5` (Vibe's built-in alias for `mistral-vibe-cli-latest`) for both lead and child agents.

2. **Plugin layout** — triggered when the repository has at least one exportable plugin contribution (parsed `skills/<name>/SKILL.md` or translatable `mcp_servers`):
   - `plugins/<plugin-name>/plugin.json` (Agent Plugins 1.0 manifest with `extensions["ai.mistral.vibe"]`)
   - `plugins/<plugin-name>/skills/<name>/...` (complete skill directories)
   - `plugins/<plugin-name>/mcp.json` (`$schema` + `mcpServers` with `stdio` and `streamable-http` transports)
   - `plugins/<plugin-name>/ai.mistral.vibe/hooks.toml` + `plugins/<plugin-name>/hooks/` (translates `pre_tool_use` → `pre_tool`, `post_tool_use` → `post_tool`, `post_response` → `post_agent`; unsupported events such as `on_session_start`, `pre_response`, `on_error`, `on_session_end` are reported as skipped)
   - `plugins/<plugin-name>/skills/tool-<name>/` (script-backed `tools/*.yaml` with `implementation.type: script` are wrapped as Vibe skills with their script; declarative-only `tools/*.yaml` remain in `prompts/<lead>.md`)
   - `plugins/<plugin-name>/ai.mistral.vibe/knowledge/<slug>/KNOWLEDGE.md` (non-`always_load` Markdown knowledge files translated with Vibe frontmatter for on-demand discovery; `always_load: true` entries remain in `prompts/<lead>.md`)
   - `plugins/<plugin-name>/ai.mistral.vibe/agents/<child>.toml` (Vibe 3.0.4 plugin subagent schema: `schema_version = 1`, `agent_type = "subagent"`, `display_name`, `description`, `instructions`)
   - Companion lead at `agents/<lead>.toml` and `prompts/<lead>.md` (referencing bundled children as `<toolNamespace>:<child>`), keeping `vibe --agent <lead>` directly launchable.

### Component classification & skipped assets

- **Triggers plugin export:** valid parsed skills (`skills/<name>/SKILL.md`), translatable MCP servers (`stdio` with non-reserved env and available commands, or `streamable-http`), and non-`always_load` Markdown knowledge files (`<= 256 KB`).
- **Does not trigger plugin export:** child agents alone, `always_load: true` knowledge (folded into lead prompt), empty `skills/` or `hooks/` directories, unparsable `SKILL.md` files, SSE MCP servers, OpenGAP `hooks/hooks.yaml`, `tools/*.yaml`, and non-Markdown or oversized knowledge files. Non-plugin/skipped assets are reported by path or manifest key without printing secret values.

### Conflict detection & overwrite

Before writing anything to `$VIBE_HOME`, the exporter preflights every planned destination (including nested skill files):
- Identical files are skipped (`unchanged`), making repeated exports idempotent.
- If any destination has differing content or a file/directory collision, the exporter lists all conflicts and aborts with zero writes.
- Pass `--force` to replace differing files; unrelated files in `$VIBE_HOME` are always preserved.

### Single-file bundle compatibility (`-o FILE`)

Passing `-o <file>` preserves the legacy workspace bundle format (`AGENTS.md`, `.vibe/config.toml`, `.vibe/mcp.json`, `.vibe/agents/<name>.toml`, `.vibe/skills/`) using machine-findable section headers (`# === <path> ===`) and leaves `$VIBE_HOME` untouched.

### Export field mapping

| gitagent (`agent.yaml` + files) | Mistral Vibe |
|----------------------------------|--------------|
| `name` (slug in manifest) | `AGENTS.md` H1 title; `.vibe/config.toml` `default_agent` |
| `description` | First identity line of `AGENTS.md` |
| `SOUL.md` / `RULES.md` / `DUTIES.md` | Verbatim sections of `AGENTS.md` |
| `model.preferred` | `.vibe/config.toml` `[model]` with `provider = "mistral"`, `model = "<preferred>"` |
| `skills/*` directories | Copied to `.vibe/skills/<dirname>/`; listed in `skill_paths = [".vibe/skills"]` and `enabled_skills` |
| `agents.<name>` (+ optional `agents/<name>/SOUL.md` on disk) | `.vibe/agents/<name>.toml` with `schemaVersion = 1`, `agentType = "subagent"`, `name`, `description`, `prompt` |
| `agents.<name>.delegation.triggers` | Subagent TOML `tools` list |
| `mcp_servers` | `.vibe/mcp.json` (`mcpServers`) + an MCP tool documentation section in `AGENTS.md` |
| `compliance` | Compliance constraints section in `AGENTS.md` and approval flags at run time (see below) |
| `tools/*.yaml`, `knowledge/` | Documented sections in `AGENTS.md` |

## Run

```bash
gitagent run -d ./my-agent -a vibe                 # interactive session
gitagent run -d ./my-agent -a vibe -p "Say hello"  # headless single-shot
```

The runner stages an isolated temporary workspace (`gitagent-vibe-<random>`), writes the exported bundle, copies `hooks/` when present, prints the launch attribution (workspace path, resolved approval flags, model, adapter), and spawns `vibe` there. The workspace is removed best-effort when the CLI exits. `--workspace` is not applied (the temporary workspace is authoritative) — the runner prints an informational notice like the OpenCode adapter.

### Approval-mode derivation (supervision mapping)

Approval flags are derived **only** from the manifest (`compliance.supervision.human_in_the_loop`); gitagent adds no new CLI flags:

| `human_in_the_loop` | vibe CLI flags |
|---------------------|----------------|
| `none` | `--auto-approve` |
| `conditional` | `--smart-approve` |
| `advisory` | `--smart-approve` |
| `always` (or absent) | none — vibe's own approval defaults |

The `VibeRunOptions` shape carries internal booleans (`autoApprove`, `smartApprove`) purely as a testability seam; they take precedence over the manifest when present and are always shown in the reported launch flags.

### Auto-detection

`gitagent run -a git` auto-detects the adapter in this order (`-a`/`--adapter` itself defaults to `claude`):
`.gitagent_adapter` file > model hints (`claude*`→claude, `gpt`/`o1`/`o3`→openai, `mistral*`/`codestral*`→vibe) > `.vibe` directory present > other file hints (CLAUDE.md, `.cursorrules`, `crew.yaml`, `.lyzr_agent_id`, `.github_models`, `opencode.json`) > claude default.

Session continuation flags (`--continue` / `--resume` / `--session-id`) are claude-adapter-only and rejected for vibe.

## Import

```bash
gitagent import --from vibe ./vibe-project -d ./imported-agent
```

### Import field mapping

| Mistral Vibe | gitagent |
|--------------|----------|
| `AGENTS.md` persona/id sections | `SOUL.md` |
| `AGENTS.md` rule/constraint/compliance sections | `RULES.md` |
| `AGENTS.md` (sectionless) | Preserved verbatim in `SOUL.md` |
| `.vibe/config.toml` `default_agent` | `agent.yaml` `name` (normalized to `^[a-z][a-z0-9-]*$`) |
| `.vibe/config.toml` `model` (string or `[model].model`) | `agent.yaml` `model.preferred` |
| Identity section first line | `agent.yaml` `description` (fallback: "Imported from Vibe workspace: …") |
| `.vibe/skills/<name>/` | `target/skills/<name>/` (unchanged) + `agent.yaml` `skills[]` |
| `.vibe/agents/<name>.toml` | `target/agents/<name>/agent.yaml` + `SOUL.md` (gitagent subagent layout) |
| `.vibe/mcp.json` `mcpServers` | `agent.yaml` `mcp_servers` |

Unrecognized `config.toml` fields are ignored. Malformed TOML/JSON, or names containing path separators, `..`, or leading `-`/`.`, abort the import with the offending file named — no partial `agent.yaml` is written.

## MCP configuration

`mcp_servers` entries map to the standard Vibe `.vibe/mcp.json`:

```json
{
  "mcpServers": {
    "postgres": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-postgres"],
      "env": { "DATABASE_URL": "postgres://..." }
    }
  }
}
```

`env` and `headers` values are serialized **verbatim** — see the security disclosure below.

## Subagent TOML format

```toml
schemaVersion = 1
agentType = "subagent"
name = "researcher"
description = "Looks things up"
prompt = "You do web research. Verify sources before answering."
tools = ["web-search"]
```

Keys are snake_case-friendly basic keys; values are limited to strings, numbers, booleans, and string arrays. gitagent ships a strict, dependency-free TOML serializer/parser for this subset — anything it cannot parse aborts the operation loudly.

## Security disclosures (accepted risks & mitigations)

This section is required by the approved STRIDE threat model for this adapter (spec rows TB-1/TB-2, TB-4, TB-6; see DOC-03).

### Prompt-injection surface in exported instruction files (MS-01)

Exported `AGENTS.md`, subagent TOML `prompt` fields, and skill files are the agent's *definition*: gitagent performs **no semantic sanitization** of persona/rule/skill text. A malicious or compromised agent definition is a prompt-injection payload surface that the vibe CLI will treat as live instructions. Only export and run agents you have vetted. (Mitigation: review diffs of `AGENTS.md`/`.vibe/` before running; never export untrusted repositories.)

### `vibe` binary resolution trusts your PATH (MS-05)

gitagent resolves `vibe` with the standard OS PATH lookup (then `~/.local/bin/vibe`, then the npm global bin). It never downloads binaries or falls back to interpreted code, and it fails safely with install guidance when nothing is found. Residual risk: an attacker who earlier plants an executable named `vibe` in your PATH can shadow the real binary. Recommendation: keep PATH clean and minimal in CI (e.g. `env PATH=/usr/local/bin:/usr/bin gitagent run -a vibe …`).

### MCP env/headers secrets are serialized in clear text (MS-07)

MCP `env` and `headers` values from `agent.yaml` appear verbatim (no redaction) in `.vibe/mcp.json`, in the temporary run workspace, and in `export -f vibe` stdout/output-file output — parity with `buildMcpServersConfig` used by the claude/cursor/gemini/codex adapters. Anyone who can read the exported workspace, terminal scrollback, or a committed output file can read those values. Recommendation: add exported output files and `AGENTS.md`/`.vibe/` artifacts to `.gitignore`, and inject secrets at run time rather than committing them.

### Runner hardening in place

- Subagent/skill names are path-validated (no separators, `..`, leading `-`/`.`) before any file write, and all writes are forced inside the export target (MS-02/MS-03).
- Prompts and agent names are passed as single argv entries (execFile-style, never `shell: true`); approval flags come only from the fixed mapping above (MS-04).
- Imports abort on parse errors naming the offending file and path-validate every derived name before creating directories (MS-06).
- Run workspaces use a cryptographically random suffix and refuse to follow pre-existing paths; clean-up is best-effort and never masks the CLI exit code (MS-08/RUN-09).
- Every launch prints its workspace path, resolved approval flags, model, and adapter before spawning (MS-09).
- Unparsable skills are skipped with a warning; pathological inputs complete or fail cleanly — never hang (MS-10).

## Lossy translations

| What is lost | Risk | Recommended mitigation |
|--------------|------|-------------------------|
| Compliance supervision semantics beyond flags — markdown constraints are advisory text in `AGENTS.md`; gitagent cannot enforce vibe's behavior at run time (rows TB-1/TB-2) | Agent may drift from declared supervision policy | Use the approval-mode mapping; review generated `AGENTS.md` |
| Approvers/thresholds and non-string MCP options do not survive export | Loss of guardrail fidelity | Re-check `compliance` in the manifest; keep thresholds in `RULES.md` text |
| Import side: version/author/license/tags and gitagent-specific compliance blocks are not reconstructed from a `.vibe` workspace | Imported agent loses provenance metadata | Copy `version`/`tags`/`compliance` back into `agent.yaml` after import |
| Skill frontmatter `allowed-tools` is documented in `AGENTS.md` but not enforced by vibe | Over-broad tool use | Restrict tools via the subagent `tools` list or vibe config |
