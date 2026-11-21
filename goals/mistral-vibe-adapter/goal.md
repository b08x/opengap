# Goal: Add Mistral Vibe Adapter Support to OpenGAP

Add first-class support for Mistral Vibe (`vibe`) as an adapter and runner within OpenGAP (`gitagent`). This enables exporting GitAgent definitions into native Mistral Vibe workspace configurations (`AGENTS.md`, `.vibe/config.toml`, `.vibe/agents/*.toml`, `.vibe/skills/`, and `.vibe/mcp.json`), running them via the `vibe` CLI with compliance supervision mapping, auto-detecting Vibe projects from model hints or folder structure, and importing `.vibe` workspaces back into standard `agent.yaml` manifests.

## Shared Understanding

- **Facts**: See [`facts.md`](file:///home/b08x/WorkspaceV3/opengap/goals/mistral-vibe-adapter/facts.md) for the agreed-upon outcomes and verified behaviors.

## Execution Plan

- **Plan**: See [`plan.md`](file:///home/b08x/WorkspaceV3/opengap/goals/mistral-vibe-adapter/plan.md) for the phased implementation steps, touched files, and verification gates.

## Done Condition

The goal is complete when:
1. `src/adapters/vibe.ts` and `src/runners/vibe.ts` are fully implemented and integrated with `src/adapters/index.ts`, `src/commands/export.ts`, `src/commands/run.ts`, `src/commands/import.ts`, and `src/runners/git.ts`.
2. `gitagent export -f vibe` and `gitagent run -a vibe` work reliably against OpenGAP agents.
3. `gitagent import --from vibe` successfully parses a `.vibe` directory into `agent.yaml`.
4. Comprehensive unit tests in `src/adapters/vibe.test.ts` pass with `npm test`.
5. Full documentation is published in `docs/adapters/vibe.md` and added to adapter inventory tables.
