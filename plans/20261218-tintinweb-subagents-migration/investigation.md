# Tintinweb subagents migration investigation

## Recommendation

Try Tintinweb in a separate Pi profile. If the live agent view improves review and steering, port the review workflows first. Keep the shared package pin until the pilot checks pass.

## Baseline

This investigation compares the installed Nico package, [v0.87.0 at `52e68e9`](https://github.com/nicobailon/pi-subagents/tree/52e68e9ef0e563d5c97b28519f9999f1b5fbbbea), with the published [Tintinweb v0.27.0](https://github.com/tintinweb/pi-subagents/tree/v0.27.0). It also checks [Tintinweb `master` at `3516ad0`](https://github.com/tintinweb/pi-subagents/compare/v0.27.0...3516ad06d28baf89ebf087a56aeb33a43b7e9976) where it differs. The sandbox uses Pi 1.6.1; the local CLI reports 1.10.0. Both meet the release's stated Pi minimum. That does not prove runtime compatibility.

The user package pin lives in [`sandbox/agent-lab/pi/settings.json`](../../sandbox/agent-lab/pi/settings.json). [`setup.sh`](../../sandbox/agent-lab/pi/setup.sh) installs it and writes Nico's launch limits. The dotfiles checkout itself publishes agent and skill resources via [`package.json`](../../package.json); it does not vendor the subagent engine. Author changes in `ai/` or `ai-renderer/`, then regenerate `ai-rendered/`. The investigation only checks sources. It does not install Tintinweb or run a migration pilot.

## What improves

- **Live operator control.** Tintinweb's [FleetView and conversation viewer](https://github.com/tintinweb/pi-subagents/blob/v0.27.0/README.md#ui) make running agents visible. The operator can open a transcript and steer without asking the parent model to find the run.
- **Simpler common workflows.** `Agent` handles direct delegation. [`SubagentWorkflow`](https://github.com/tintinweb/pi-subagents/blob/v0.27.0/docs/workflows.md) supports saved scripts, schema-checked leaves, and pipelines that advance each item without waiting for slower items. That suits read-only fan-out and repeated review flows.
- **More consistent child tool setup.** Tintinweb runs foreground and background children as in-process Pi sessions and exposes controls for extensions and tools. This removes one distinction in Nico's setup. It also means background workers are tied to the parent process. Favor it for interactive review, but do not assume equivalent failure recovery.

The UI and operator control are the main reasons to switch. Use the same review task in both profiles. Compare how many steps it takes to open a transcript, find a result, or steer a busy agent.

## Compatibility

### Profiles, hooks, and tests

Tintinweb [loads packaged agents](https://github.com/tintinweb/pi-subagents/blob/v0.27.0/docs/packages.md#naming) through the existing resource manifest. It uses the literal frontmatter name and does not prepend `package: mzizzi`. Tintinweb reserves `:` for plugin namespaces and skips agent files whose `name:` contains it. Its package loader does not assign those namespaces, so `mzizzi:standard` is not a valid dispatch name. Emit names such as `mzizzi.standard` explicitly in the [Pi renderer](../../ai-renderer/render_ai.py). Leave Claude rendering unchanged. Map `allowNestedSubagents` to narrow `allowed_subagents` lists for `standard` and `delegator`. Disable fallback so a missing named reviewer fails instead of using `general-purpose`. Rewrite the [loader test](../../ai-renderer/tests/check_ai_loaders.mjs) to exercise the selected engine, not Nico's private imports.

The new package does not read Nico's split config or reproduce its model policy. Recheck model pins, dispatch precedence, out-of-scope models, queue limits, and deadline behavior rather than copying values. Revisit the generated delegator in `APPEND_SYSTEM.md`: [`install-delegator.mjs`](../../sandbox/agent-lab/pi/install-delegator.mjs) does not replace an existing file. On published Tintinweb, replace-mode agents omit the parent instruction files. Inspected `master` restores those files from the parent session; it does not make a different target checkout the config root. Test the effective rules in the child, including project-specific rules and the local Claude-rules extension.

The local [worktree](../../config/pi/extensions/worktree/index.js), [cron](../../config/pi/extensions/cron/jobs.js), and [attention](../../config/pi/extensions/attention-control/index.js) extensions check `PI_SUBAGENT_CHILD`. Tintinweb uses a different child marker. Use explicit child exclusions or session-aware guards. Check startup side effects too: excluding an extension can block its tools and bound hooks without preventing its factory from running. Check foreground, background, and nested children for actual web and MCP tool calls where allowed, not just discovery. Test that the reviewer gains no extra tools. Make the [worktree terminal test](../../config/pi/tests/worktree-terminal.test.mjs) load the configured package; its current npm path does not prove behavior on the installed Git pin or on Tintinweb.

### Dotfiles workflow ports

- **Ordinary brainstorm and planning.** Use direct `Agent` calls for simple reviews and decisions. Keep decisions about which findings to act on with the coordinator.
- **Adversarial review and correctness.** Keep scope preparation, schema semantics, the `complete`/`unavailable` envelope, and report formatting. Keep correctness decisions and edits in the coordinator. Replace Nico's captured `structured_output` with a Tintinweb workflow leaf that uses `schema` and calls `StructuredOutput`. Fetch the full workflow result by run ID, not the truncated notification. Treat a missing, invalid, or aborted result as unavailable. Plain `Agent` has no schema parameter. Sources: [Pi review template](../../ai/mzizzi/skills/adversarial-review/_templates/pi.md.j2) and [Tintinweb structured output](https://github.com/tintinweb/pi-subagents/blob/v0.27.0/docs/workflows.md#agentprompt-opts).
- **Quality review.** Use parallel background `Agent` calls with keyed, read-only reviewers if the parent needs to triage reports as they arrive. Use a saved `parallel` workflow if batched results are enough. Keep the existing rule that missing required coverage blocks edits. Source: [Pi quality template](../../ai/mzizzi/skills/fix-quality/_templates/pi.md.j2).
- **Implementation and detached PR review.** Leave worktree entry, cleanup, Git state, and task updates in the coordinator. Use direct agents for phase work in the prepared checkout. Tintinweb's disposable worktree mode does not replace the parent checkout. Keep live or pending children from being stranded by a parent worktree switch. Sources: [implementation skill](../../ai/mzizzi/skills/implement-plan/SKILL.md.j2) and [PR review skill](../../ai/mzizzi/skills/review-pr/SKILL.md.j2).
- **Auto-brainstorm.** Its [Pi template](../../ai/mzizzi/skills/auto-brainstorm/_templates/pi.md.j2) keeps one live interviewee blocked on `contact_supervisor`; the parent handles the exact pending request, including `STOP`. Tintinweb's steer sends a message to a running agent. Resume continues a settled session. Neither provides a blocking request/reply. The unreleased child-session events help extensions observe a child; they do not add the interview protocol. Prefer resume if that workflow change is acceptable. Do not rebuild a general supervisor protocol for one skill without a need for exact parity.

Interactive `implement-plan` and `review-pr` already enter the target worktree before they start children. Those paths do not need a separate child `cwd`. The gap applies when a caller stays in one checkout and delegates to a child in another. `Agent` cannot select that directory. [Tintinweb's RPC](https://github.com/tintinweb/pi-subagents/blob/v0.27.0/docs/rpc.md) can set it, but agent and config discovery still use the parent project, and the runner treats a different target checkout as untrusted. Check the child's effective rules and tools before relying on that path.

## Rollout gates

1. **UI trial.** Run pinned Tintinweb in a separate profile with no Nico engine. Compare transcript navigation, progress, steering, and result retrieval on the same ordinary review. Do not change the sandbox pin to run this trial.
2. **Dotfiles pilot.** Port one direct review and one structured adversarial review. Check exact agent selection, child permissions, tool calls, a long report, malformed or missing output, and no edits after unavailable review. Then check nested work and parent worktree switching before porting the wider skills.
3. **Workflow parity.** Run detached PR review through a failure and check cleanup. Check that an implementation worker uses the prepared checkout and preserves parent task state. Run an auto-brainstorm across a review round and check transcript continuity through the final decision. If the port uses resume, treat that as a workflow change, not an exact match.

If any needed workflow fails these checks, keep separate profiles rather than load both engines into the shared one. No test shows which tools both engines expose to children when loaded together.
