# Implementation Plan: Mistral Vibe Adapter for OpenGAP

## Solution Approach

OpenGAP (`gitagent`) standardizes AI agent definitions across multiple target agent frameworks (Claude Code, Gemini CLI, Cursor, Codex, OpenCode, etc.). This plan implements first-class support for **Mistral Vibe** (`vibe`) as both an export target and an execution runner.

The implementation follows the established architecture of OpenGAP Tier-1 adapters:
1. **Adapter Core (`src/adapters/vibe.ts`)**: Pure transformation functions translating `agent.yaml`, markdown personas (`SOUL.md`, `RULES.md`, `DUTIES.md`), skills (`skills/*/SKILL.md`), subagents, and MCP definitions into Mistral Vibe artifacts:
   - `AGENTS.md`: Full instruction context, behavioral constraints, and MCP tool documentation.
   - `.vibe/config.toml`: Project settings, default agent, enabled skills, and model hints.
   - `.vibe/mcp.json`: Standardized `mcpServers` configuration.
   - `.vibe/agents/<name>.toml`: Subagent definitions adhering to Vibe `schemaVersion = 1` and `agentType = "subagent"`.
   - `.vibe/skills/<name>/SKILL.md`: Native skill directories.
2. **Execution Runner (`src/runners/vibe.ts`)**: Prepares an isolated staging workspace with all generated files, maps GitAgent compliance supervision (`human_in_the_loop`) to Vibe approval flags (`--auto-approve`, `--smart-approve`), resolves the `vibe` CLI binary, and executes interactive or headless sessions.
3. **CLI Integrations**: Wires `vibe` into `commands/export.ts` (`-f vibe`), `commands/run.ts` (`-a vibe`), `runners/git.ts` (`detectAdapter`), and `commands/import.ts` (`--from vibe`).
4. **Testing & Documentation**: Adds unit tests with Node test runner in `src/adapters/vibe.test.ts` and author comprehensive documentation in `docs/adapters/vibe.md`.

---

## Ordered Implementation Steps

### Step 1: Core Mistral Vibe Adapter (`src/adapters/vibe.ts` & `src/adapters/index.ts`)
- **Files Touched**:
  - `src/adapters/vibe.ts` (new)
  - `src/adapters/index.ts` (export registration)
- **Details**:
  - Implement `exportToVibe(dir: string): VibeExport` returning:
    - `instructions`: String content for `AGENTS.md`.
    - `config`: TOML string for `.vibe/config.toml`.
    - `mcp`: MCP servers object for `.vibe/mcp.json`.
    - `subagents`: Map of subagent filenames to TOML strings (`schemaVersion = 1`, `agentType = "subagent"`).
    - `skills`: List of skill files to copy/link.
  - Implement TOML string serializer helper for configuration and subagent schemas.
  - Implement `exportToVibeString(dir: string): string` with markdown section delimiters for CLI output.
  - Export `exportToVibe` and `exportToVibeString` in `src/adapters/index.ts`.
- **Verification**:
  - Run `npm run build` with zero TypeScript errors.

### Step 2: CLI Export Command (`src/commands/export.ts`)
- **Files Touched**:
  - `src/commands/export.ts`
- **Details**:
  - Import `exportToVibeString` from `../adapters/index.js`.
  - Add `vibe` to `-f, --format` option description and supported format list.
  - Add `case 'vibe': result = exportToVibeString(dir); break;` to format switch.
- **Verification**:
  - `npm run build`
  - `node dist/index.js export -f vibe -d examples/gitagent-helper` prints valid Vibe bundle output.

### Step 3: CLI Runner Implementation (`src/runners/vibe.ts` & `src/commands/run.ts`)
- **Files Touched**:
  - `src/runners/vibe.ts` (new)
  - `src/commands/run.ts`
- **Details**:
  - Define `VibeRunOptions` (prompt, workspace, autoApprove, smartApprove).
  - Implement `runWithVibe(agentDir: string, manifest: AgentManifest, options: VibeRunOptions)`:
    - Prepare temporary directory `gitagent-vibe-<hash>`.
    - Write `AGENTS.md`, `.vibe/config.toml`, `.vibe/mcp.json`, and `.vibe/agents/<name>.toml`.
    - Copy skills into `.vibe/skills/<name>/`.
    - Copy `hooks/` if present.
    - Map compliance: `none` -> `--auto-approve`, `conditional`/`advisory` -> `--smart-approve`, `always` -> default.
    - Support `--auto-approve` / `--yolo` CLI flags.
    - Check for `vibe` binary in PATH or fallback search.
    - Spawn `vibe` with appropriate arguments (`-p <prompt>`, `--agent <name>`).
  - Wire `runWithVibe` into `src/commands/run.ts` switch statement under `case 'vibe':`.
- **Verification**:
  - `npm run build`
  - `node dist/index.js run -d examples/gitagent-helper -a vibe --help` checks option wiring.

### Step 4: Auto-Detection (`src/runners/git.ts`)
- **Files Touched**:
  - `src/runners/git.ts`
- **Details**:
  - In `detectAdapter`:
    - Check if `manifest.model?.preferred` starts with `mistral` or `codestral` -> return `'vibe'`.
    - Check if `.vibe` directory exists in `agentDir` -> return `'vibe'`.
- **Verification**:
  - `npm run build`
  - Tested via automated unit test in `src/adapters/vibe.test.ts`.

### Step 5: Importer from Mistral Vibe (`src/commands/import.ts`)
- **Files Touched**:
  - `src/commands/import.ts`
- **Details**:
  - Implement `importFromVibe(sourcePath: string, targetDir: string)`:
    - Read `AGENTS.md` and parse personality/rules into `SOUL.md` and `RULES.md`.
    - Parse `.vibe/config.toml` (extract default agent / model preferences).
    - Import `.vibe/skills/` into `skills/`.
    - Convert `.vibe/agents/*.toml` into GitAgent subagents.
    - Write valid `agent.yaml`.
  - Add `vibe` to `importCommand` `--from` options and dispatch switch.
- **Verification**:
  - `npm run build`
  - Tested via automated round-trip test.

### Step 6: Unit Test Suite (`src/adapters/vibe.test.ts`)
- **Files Touched**:
  - `src/adapters/vibe.test.ts` (new)
- **Details**:
  - Test `exportToVibe`: verify `AGENTS.md` instructions, `.vibe/config.toml`, `.vibe/mcp.json`, subagent `.toml` files, and skill copying.
  - Test `exportToVibeString`: verify section headers and serialization.
  - Test `detectAdapter`: verify mistral model hints and `.vibe` folder detection.
  - Test `importFromVibe`: verify reconstructing `agent.yaml` from a mock `.vibe` workspace.
- **Verification**:
  - `npm run build && npm test`
  - All test suites (including existing codex, cursor, mcp-servers, and vibe) pass with 0 failures.

### Step 7: Documentation & Inventory
- **Files Touched**:
  - `docs/adapters/vibe.md` (new)
  - `README.md`
  - `docs.md`
- **Details**:
  - Write `docs/adapters/vibe.md`: overview, installation, field mapping (export & import), approval modes, MCP configuration, subagent formats, and example commands.
  - Update adapter inventory table in `README.md` and `docs.md`.
- **Verification**:
  - Validate all links and document formatting.

---

## Risks and Mitigation

1. **TOML Serialization Complexity**:
   - *Risk*: Without external TOML library dependencies, serializing complex nested structures could introduce syntax issues.
   - *Mitigation*: Mistral Vibe subagents and `config.toml` follow a well-defined, flat/shallow schema (primitives, string lists, simple tables). We implement a clean, strict TOML formatting utility tested with edge cases.
2. **Subagent Schema Compatibility**:
   - *Risk*: Different Vibe releases might use `agentType` vs `agent_type`.
   - *Mitigation*: As verified from Mistral Vibe documentation and tests, Vibe supports `schemaVersion = 1` with `agentType = "subagent"`. We emit schemaVersion 1 with both standard fields.
3. **Execution Environment Dependencies**:
   - *Risk*: `vibe` executable may not be installed in all CI/user environments.
   - *Mitigation*: `runWithVibe` checks for `vibe` presence before spawning and produces friendly installation guidance when missing. All automated unit tests mock child process execution or test export/import without invoking `vibe`.
