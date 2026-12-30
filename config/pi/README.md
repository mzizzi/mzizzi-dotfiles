# Pi extensions

Run from the repo root, then `/reload` in Pi. The sandbox and devcontainer do this on every start.

```sh
bash sandbox/agent-lab/bin/setup-pi.sh
```

This links everything in `extensions/` and registers the repo as a Pi package.

- **attention-control:** response style. Edit `style.md`.
- **codex-footer:** status footer.
- **cron:** scheduled prompts. Jobs run only while their session is open.
- **structured-output.js:** schema-checked JSON for scripts. See `pi --help`.
- **tasks:** task tracker. Do not also load upstream `pi-tasks`; the tool names clash.

## Mzizzi Pi package

Supplies the mzizzi skills, agents and Claude rules loader. The agents need `pi-subagents`, installed separately.

## Main-session delegator

Setup creates `APPEND_SYSTEM.md` in the Pi profile once. After that it is yours to edit.

## Worktrees (interactive pilot)

Moves a saved interactive session into a worktree and back. It changes the working directory only; it does not isolate files. If a switch goes wrong, run `/worktree-status`, then enter the checkout you want by path. Checked on Linux only.

## Tests

```sh
npm ci --omit=dev --legacy-peer-deps
node --test config/pi/tests/*.test.mjs sandbox/agent-lab/tests/*.test.mjs
```

Tests that need `pi` skip without it. The Claude rules package test is opt-in: set `PI_CLAUDE_RULES_CANDIDATE` to a full commit SHA, plus `PI_CLAUDE_RULES_CHECKOUT` if that commit is unpublished.
