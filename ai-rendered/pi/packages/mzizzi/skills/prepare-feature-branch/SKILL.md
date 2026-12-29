---
name: prepare-feature-branch
description: Put a plan's implementation work onto a <username>/<slug> feature branch, reusing the branch if it exists, and commit the plan document onto it. The source of truth for that naming convention. Use when work against a plan directory needs somewhere to land.
disable-model-invocation: false
---

Keep `<skill-dir>` and the plan path absolute. Only an interactive parent can use the worktree extension to enter another checkout. A delegated coordinator stays in its assigned checkout.

# Prepare Feature Branch

Get the working tree onto the right branch for a plan before any code is written, so the resulting diff maps back to the plan and never lands on the trunk.

This is the single source of truth for the branch-naming convention. That matters beyond tidiness: a plan is usually implemented over several runs, and every run has to derive the _same_ name from the plan directory or it forks a second branch instead of continuing the first. Deriving it in one place is what makes those runs agree.

## Convention

```text
<username>/<slug>
```

- `<username>` — local-part of `git config user.email` (`mhzizzi@gmail.com` → `mhzizzi`). For GitHub noreply addresses of the form `<numeric-id>+<username>@users.noreply.github.com`, use only `<username>` (`354423602+super-crispy@users.noreply.github.com` → `super-crispy`). Legacy `<username>@users.noreply.github.com` addresses already use the username. Keep the local-part unchanged for other addresses, including plus-addresses.
- `<slug>` — plan directory basename with the leading `yyyymmdd-` stamp stripped (`20260713-oauth-token-refresh` → `oauth-token-refresh`)

The same string names the worktree, when the branch already lives in one.

## Step 1: Inspect

Run the bundled script with the plan directory (a path to `plan.md` works too — it resolves to the parent directory):

```bash
bash "<skill-dir>/scripts/inspect_branch_state.sh" plans/20260713-oauth-token-refresh
```

`<skill-dir>` is the directory this `SKILL.md` was loaded from.

The script prints the branch and Git state as `KEY=value` lines ending in a recommended `ACTION`. It does not switch branches, create worktrees, or commit.

Uncommitted changes are classified in the script, not here: the plan directory this run is about is reported as `PLAN_DIR_DIRTY`, everything else as `OTHER_DIRTY` with a count and the porcelain lines, so there is no judgment call left for you at this step. `ACTION` covers only where the branch comes from; pending edits are separate state that Step 2 settles.

`ACTION` is one of `stay`, `enter-worktree`, `switch`, `judge-current-branch-then-create`, or `create`. On failure it prints an `ERROR=` line instead (not a git repository, no such path, no configured `user.email`) — report that to the user rather than working around it.

When the fetch fails, the script prints git's error after the `KEY=value` lines. `TRUNK_BEHIND` is then counted against an old remote ref, so tell the user the count may be stale and why.

If Git reports "Read-only file system", "Permission denied" under `.git`, or "dubious ownership", report the exact error and stop. Do not invent permission elevation, change ownership/trust settings, or use another workaround.

### Delegated checkout check

For a delegated `implement-plan`, the supervisor supplies exclusive use of a registered feature checkout as the child's `cwd` and the absolute plan path **inside that checkout**. The supervisor can reuse the feature worktree or prepare it before starting the child. Keep the parent's session in place. Resolve any branch, pending-edit or plan-transfer decision before delegation; do not silently copy a dirty plan.

As the child, run Step 1 from the assigned checkout. Require `ACTION=stay`, the reported `WORKTREE_PATH` to resolve to the assigned checkout root, the plan to be tracked there, and `PLAN_DIR_DIRTY=no` and `OTHER_DIRTY=no`. On a mismatch, stop before mutation and report the expected branch and checkout to the supervisor. Do not switch branches, create worktrees, call `EnterWorktree`, or use a plan from the parent checkout. On success, report the branch and path and return to `implement-plan`. Steps 2–5 below are for the interactive parent.

## Step 2: Settle any pending edits

Skip this entirely when `OTHER_DIRTY=no`, which is the common case — and also when `ACTION=enter-worktree`, since the edits stay behind in this working tree. The destination can already be dirty; report its actual state rather than claiming it is clean.

Otherwise the user has work in progress outside the plan directory, and it has to go somewhere before implementation starts — pending edits left in place get attributed to the implementation by whatever reviews the working-tree diff afterward. Which destination is right depends on whether that work belongs with this plan, and only the user knows. Use a human-question tool, or ask a numbered question and wait. Include the reported paths:

- **Commit onto the feature branch** — carried across the switch and committed there before implementation starts, as its own commit. Right when the edits are groundwork for this plan.
- **Commit where you are** — committed on the current branch first, before branching. Right when the edits are unrelated and belong on the trunk.
- **Stash** — set aside for the user to restore later.
- **Leave them** — proceed with a mixed diff, accepting that the review passes will see the edits as part of the implementation.

Recommend the first when the paths look like groundwork for this plan and the second when they don't; say which you think it is in one line. Carry out the answer at the point it applies — "commit where you are" happens before Step 3, "commit onto the feature branch" after it. On `stay` those two are the same commit, so offer it once.

Never stash without being asked to. A stash is silent and easy to forget, so it's a fine answer from the user and a bad guess on their behalf.

## Step 3: Act on the recommendation

**`stay`** — already on the branch. Nothing to do.

**`enter-worktree`** — the branch lives in a worktree elsewhere: Call `EnterWorktree({path: "<WORKTREE_PATH>"})` by itself with only the path. On success, continue automatically at Step 4 in that checkout. On failure, stop.

**`switch`** — the branch exists in this working tree: `git switch <BRANCH>`.

**`judge-current-branch-then-create`** — the conventionally-named branch doesn't exist, but you're sitting on some _other_ non-trunk branch, and it might be hand-named feature work for this same plan. Decide before doing anything else:

- It's for this plan (e.g. `feat/oauth-refresh` when the plan is `20260713-oauth-token-refresh`) → stay on it. One piece of work shouldn't span two branches.
- It's unrelated → `git switch -c <BRANCH> <TRUNK>`, weighing `TRUNK_BEHIND` first as in `create` below. Name the local trunk explicitly here: `HEAD` is the unrelated branch, so it's the one case where the base isn't where you're standing.

If the current branch's purpose is ambiguous, ask the user before switching.

**`create`** — no feature work for this plan exists and you're on the trunk. The script has already fetched, so `TRUNK_BEHIND` says how many commits the local trunk is missing from `<REMOTE>/<TRUNK>`:

- Greater than zero → say so and ask whether to update the trunk first (`git pull --ff-only`) before branching. Only the user knows whether those commits matter to this plan, and starting from a stale base is tedious to unpick later.
- Zero, or `REMOTE` is empty → nothing to weigh.

Start from local `HEAD` so the branch includes unpushed commits. Choose one:

- **Default:** `git switch -c <BRANCH>`.
- **Separate worktree requested:** Resolve any pending edits that need to follow first. Run `git worktree add -b <BRANCH> -- <WORKTREE_PATH> HEAD` with a fresh path under the primary checkout's `.claude/worktrees/` directory. Call `EnterWorktree({path: "<WORKTREE_PATH>"})` by itself. On success, continue automatically at Step 4. On failure, stop.

## Step 4: Commit the plan document

After worktree entry, resolve the plan directory at the same repository-relative path in the destination. Stop for a transfer decision if the plan is missing, or if Step 1 reported `PLAN_DIR_DIRTY=yes` and the destination lacks those source edits. Do not silently copy or commit elsewhere. Check the destination for plan edits before you commit.

If the plan directory has uncommitted changes in the active checkout, commit the plan directory now that you're on the feature branch:

```bash
git add -- <plan dir> && git commit --only -m "plan: <SLUG>" -- <plan dir>
```

On the branch rather than the trunk, so the plan travels with the implementation it describes and the trunk is left untouched. A markdown formatting hook may rewrite the files and fail the commit; re-run the `git add` and `git commit` once and it lands.

Name the plan directory explicitly rather than staging everything: if the user chose to leave their pending edits in place at Step 2, `git add -A` would sweep them into the plan commit.

## Step 5: Announce

Report the branch and, when in a worktree, its path — and whether it was reused or created, plus the plan commit if you made one and what became of any pending edits. Callers put this in their summary so the work is easy to find for review, and the distinction tells the user whether they're adding to existing work or starting fresh.

After worktree entry, give the absolute plan directory in the active checkout and leave that checkout active.
