# Refactor OpenGap’s Mistral Vibe export

Make `opengap export -f vibe` inspect an agent repository and install standalone agents and prompts or a native Vibe plugin according to its exportable components. Keep the lead directly launchable in both cases, preserve the explicit single-file export, and require an explicit overwrite when installed content differs.

The [accepted facts](facts.md) define the expected behavior. Follow the [approved execution plan](plan.md) for the implementation and verification steps.

The refactor is done when automated checks cover all seven accepted facts, the linked OpenGap CLI produces both layouts in isolated homes, Vibe discovers their agents and plugin contributions, and the compatibility checks in the plan pass.
