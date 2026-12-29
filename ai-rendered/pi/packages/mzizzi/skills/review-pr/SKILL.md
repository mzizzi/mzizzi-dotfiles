---
name: review-pr
description: Review a pull request's pushed head read-only — the full fix-all sweep under --apply=none, run in a throwaway worktree — and report the findings without editing anything. Use when the user asks to review a PR by number or URL and wants a report rather than edits, e.g. "review PR 123".
disable-model-invocation: true
---

Resolve `<skill-dir>` to this skill's absolute directory. Run in an interactive parent with `EnterWorktree` available.

# Review PR

Review what GitHub has for a PR, with nothing changed in the user's checkout. The PR's head is checked out in a detached worktree, `fix-all` reviews it against the merge base, and the worktree is removed afterwards. Unpushed local work is out of scope; that is `fix-all pr --apply=none`.

Pass the argument to `gh pr view` unchanged.

Record `<start>` with `git rev-parse --show-toplevel`. Take `<root>` from the primary entry in `git worktree list --porcelain -z`. If any of steps 1–3 fails, stop and show its error.

1. `gh pr view <arg> --json number,baseRefName,headRefOid`.
2. `git fetch origin pull/<number>/head <baseRefName>`.
3. `git worktree add --detach <root>/.claude/worktrees/review-pr-<number> <headRefOid>`.
4. Call `EnterWorktree` alone with `path` set to the worktree from step 3. If entry fails, skip to step 6.
5. Read and follow the `fix-all` skill at `<skill-dir>/../fix-all/SKILL.md` with arguments `--apply=none --base origin/<baseRefName>`.
6. After all reviewers finish, clean up even if review failed:
   - If entry succeeded, return to `<start>`: call `EnterWorktree` alone with `path` set to `<start>`.
   - Check that `git rev-parse --show-toplevel` matches `<start>`. If return failed, the path differs, or the review checkout has edits, keep it and report its path.
   - Otherwise run `git worktree remove <path>` for the checkout from step 3. Never force removal.

## Report

fix-all's report. If cleanup failed, say so and give the worktree path.
