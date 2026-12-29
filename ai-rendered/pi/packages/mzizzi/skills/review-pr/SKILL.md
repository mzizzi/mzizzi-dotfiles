---
name: review-pr
description: Review a PR by number or URL. Run fix-all read-only on the pushed head in a temporary worktree and report findings.
disable-model-invocation: true
---

Resolve `<skill-dir>` to this skill's absolute directory. Run in an interactive parent with `EnterWorktree` available.

# Review PR

Review only the pushed head. For unpushed local work, use `fix-all pr --apply=none`.

Record `<start>` with `git rev-parse --show-toplevel`. Take `<root>` from the primary entry in `git worktree list --porcelain -z`. If any of steps 1–3 fails, stop and show its error.

1. `gh pr view <arg> --json number,baseRefName,headRefOid` with the original argument unchanged.
2. `git fetch origin pull/<number>/head <baseRefName>`.
3. `git worktree add --detach <root>/.claude/worktrees/review-pr-<number> <headRefOid>`.
4. Call `EnterWorktree` alone with `path` set to the worktree from step 3. If entry fails, skip to step 6.
5. Read and follow the `fix-all` skill at `<skill-dir>/../fix-all/SKILL.md` with arguments `--apply=none --base origin/<baseRefName>`.
6. After all reviewers finish, clean up even if review failed:
   - If entry succeeded, return to `<start>`: call `EnterWorktree` alone with `path` set to `<start>`.
   - Check that `git rev-parse --show-toplevel` matches `<start>`. If return failed, the path differs, or the review checkout has edits, keep it and report its path.
   - Otherwise run `git worktree remove <path>` for the checkout from step 3. Never force removal.

Return the `fix-all` report. If cleanup failed, include the error and worktree path.
