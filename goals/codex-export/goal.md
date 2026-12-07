# Goal: Codex Standalone & Plugin Export

Extend OpenGAP's Codex exporter (`opengap export -f codex`) to export single-agent OpenGAP repositories as standalone OpenAI Codex artifacts (custom agent TOML roles, `SKILL.md` skills including converted workflows, and `AGENTS.md`) and multi-agent OpenGAP repositories as a Codex plugin bundle (`.codex-plugin/plugin.json`, `skills/`, `.mcp.json`, `hooks.json`, `.codex/agents/*.toml`, and `.agents/plugins/marketplace.json`), with `-o` and `--install workspace|global` support.

## Shared Understanding

See [facts.md](facts.md) for the accepted, verifiable facts defining this goal.

## Execution Plan

See [plan.md](plan.md) for the approved implementation steps and verification checks.

## Done Condition

All accepted facts in [facts.md](facts.md) are implemented, `src/adapters/codex.test.ts` covers standalone, plugin, workflow-to-skill, `--install`, marketplace, and CLI integration behavior, and `npm run build && npm test` passes with zero failures.
