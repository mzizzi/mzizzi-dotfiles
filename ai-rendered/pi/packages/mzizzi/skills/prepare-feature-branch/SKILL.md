---
name: prepare-feature-branch
description: Prepare a plan for implementation. Reuse or create its <username>/<slug> feature branch and commit the plan there.
disable-model-invocation: false
---

# Prepare Feature Branch

## Step 1: Inspect

Run in the current checkout. Use this skill's absolute directory for `<skill-dir>`:

```bash
bash "<skill-dir>/scripts/inspect_branch_state.sh" "<plan directory or file>"
```

Use `BRANCH` (`<username>/<slug>`) as the [inspector](scripts/inspect_branch_state.sh) reports it.

If the script prints `ERROR=`, report it and stop. If fetch fails, show Git's error and warn that `TRUNK_BEHIND` may be stale.

For any Git command that reports "Read-only file system" or "Permission denied" under `.git`, or "dubious ownership", report the exact error and stop. Do not change permissions, ownership or trust settings.

### Delegated checkout check

Only an interactive parent can call `EnterWorktree`. Before delegating `implement-plan`, settle branch, pending-edit and plan-transfer decisions. Give the child exclusive use of a registered feature checkout as its `cwd` and the absolute plan path there. Leave the parent session in place.

As the child, run only Step 1 in the assigned checkout. Do not switch branches or worktrees. Require `ACTION=stay`, `WORKTREE_PATH` matching its root, a tracked plan there, `PLAN_DIR_DIRTY=no` and `OTHER_DIRTY=no`. On mismatch, stop before mutation and report the expected branch and checkout to the supervisor. Otherwise report the branch and path and return to `implement-plan`.

## Step 2: Settle pending edits

Skip when `OTHER_DIRTY=no`. For `enter-worktree`, leave source edits in place and apply this step in the destination after entry.

Otherwise show the reported paths and use a question tool or ask a numbered question and wait:

- **Commit on the feature branch** after Step 3, separately from the plan. Recommend for groundwork.
- **Commit on the current branch** before Step 3. Recommend for unrelated edits.
- **Stash** only on explicit request.
- **Leave in place** and include the edits in the implementation review.

Explain your recommendation in one line. On `stay`, offer only one commit option. Apply the user's choice.

## Step 3: Follow `ACTION`

Before creating a branch, if `TRUNK_BEHIND` is positive, report the count and ask whether to update the local trunk first. Run `git pull --ff-only` only on the trunk and only if requested.

- **`stay`** — keep the current branch.
- **`enter-worktree`** — call `EnterWorktree` alone with `path` set to `<WORKTREE_PATH>`. Stop if entry fails.
- **`switch`** — `git switch <BRANCH>`.
- **`judge-current-branch-then-create`** — stay if the current branch is for this plan. If unrelated, run `git switch -c <BRANCH> <TRUNK>` from the local trunk ref, not the current `HEAD`. If unsure, ask before switching.
- **`create`** — run `git switch -c <BRANCH>` from local `HEAD` to include unpushed commits, unless the user requested a separate worktree.

For `create` in a separate worktree, resolve any edits that must follow first. Choose a fresh `<WORKTREE_PATH>` under the primary checkout's `.claude/worktrees/`. Run `git worktree add -b <BRANCH> -- <WORKTREE_PATH> HEAD`. Stop on failure; otherwise follow **`enter-worktree`**.

## Step 4: Commit the plan

After entry, check the same repository-relative plan path in the destination. If the plan or any uncommitted source edits to it are missing, ask how to transfer them before proceeding. Rerun the inspector on the destination plan for fresh paths and dirty flags only. For unrelated destination edits, apply Step 2 as `stay`.

If the active checkout has plan changes, commit only the plan directory:

```bash
git add -- <plan dir> && git commit --only -m "plan: <SLUG>" -- <plan dir>
```

If a formatting hook rewrites the plan and fails the commit, repeat both commands once.

## Step 5: Report

Report the branch, worktree path if applicable, what you created or reused, the absolute plan directory, any plan commit and how you handled pending edits. Keep the checkout for review.
