---
name: pr
description: Create and manage pull requests, following this user's PR conventions. Use for opening, viewing, or updating pull requests.
disable-model-invocation: false
---

Resolve `<skill-dir>` to this skill's absolute directory.

# Instructions

You can use the GitHub CLI (`gh`) and Git commands to access repository information.

If a git command fails with "Read-only file system" or "Permission denied" under `.git`, or with "dubious ownership", rerun the same command with elevated permissions and say why. Do not try other workarounds.

## IMPORTANT: Safety rules that must always be respected

**NEVER push directly to master or main branches without explicit user permission.**

- Always create a feature branch for changes
- The default workflow is: feature branch → pull request → review → merge

**NEVER perform destructive Git operations that could cause data loss:**

- NO force pushes (`git push --force` or `git push -f`) without explicit user permission
- NO hard resets that discard commits (`git reset --hard`)
- NO branch deletions
- NO history rewriting operations (`git rebase -i`, `git commit --amend` on pushed commits, etc.)
- NO operations that could overwrite or lose committed work

If the user requests a potentially destructive operation, deny it and ask the user to preform the task manually.

## Viewing Pull Requests

Use these commands to view and check pull requests:

- `gh pr list` - List all pull requests
- `gh pr view [number]` - View details of a specific PR
- `gh pr status` - Check the status of PRs
- `gh pr diff [number]` - View the diff of a PR
- `gh pr view [number] --comments` - Read PR comments
- `gh pr checks [number]` - Check PR CI/CD status

## Opening a Pull Request

Follow this process when creating a new pull request:

1. **Ensure branch is based on latest main/master:**
   - Run `git fetch origin` to get the latest remote state
   - Determine the default branch name (main or master) via `git remote show origin | grep 'HEAD branch'`
   - Create the new branch from the latest remote default branch: `git checkout -b <descriptive-branch-name> origin/<default-branch>`
   - This ensures the feature branch is never based on a stale local copy

2. **Stage specific files:**
   - Use `git add <file1> <directory1>...` to add ONLY the specific files and directories needed for the PR
   - Never add extra files or files containing sensitive information (secrets, credentials, .env files, etc.)
   - Use `git status` to verify what will be committed

3. **Commit changes:**
   - Write short, concise commit messages (1-2 sentences maximum)
   - Let the PR body contain detailed descriptions, not the commit message
   - Example: `git commit -m "Add user authentication feature"`

4. **Push to remote:**
   - Use `git push -u origin <branch-name>` to push and set upstream tracking

5. **Write the PR description:**
   - **PR descriptions should be minimal** - include only the essential information needed for review
     - Describe what the PR lets someone do, at the level of capabilities, not files or mechanisms. Don't name files, functions, flags, or config keys, except one pointer to the docs (README etc.). The diff and docs cover the how. Non-obvious implementation notes belong in review comments on the relevant lines.
     - Avoid colorful language in reviews
     - Avoid robotic language, executive like language, and hyperbole
     - Never use em dashes (—). Use a hyphen, a comma, or restructure the sentence instead.
     - PR descriptions are for software engineers and should be tailored for that audience
     - Avoid bombarding potential reviewers with too much information
     - Include the relevant information for human code review
     - Never include attribution to claude code, claude sessions, or anything anthropic related
   - Humans review PRs and their time is valuable - no extra or fabricated information
   - If the prompt references a specific template format then use that instead of the **Default PR Template** below.

6. **Self-check the description:**
   - Re-read it as a reviewer who hasn't seen the diff
   - Cut any line that names a file or mechanism (outside Risks), repeats the docs, counts things, or narrates the diff's structure
   - If it's longer than ~10 lines, cut again

7. **Create pull request:**
   - Use `gh pr create` to open a new pull request
   - **Create as draft by default** unless the user explicitly specifies otherwise
   - Example: `gh pr create --draft --title "Add authentication" --body "$(cat <<'EOF' ... EOF)"`

## Default PR Template

Use this template when the repository does not provide its own PR template:

```markdown
One or two sentences: what this adds and why.

* **Capability:** what it lets someone do, one line. At most 4 bullets.

Optional one-line notes, e.g. "Stacked on #N" or a known limitation.

## Risks

Only when there are security or operational risks.

* **Risk:** what can go wrong, 1-2 lines. Naming a file is fine here when the file is the risk.

## Related

Only when there are links: related PRs, GitHub issues, Linear issues, etc.

NO ATTRIBUTION TO CLAUDE CODE, CLAUDE SESSIONS, OR ANYTHING ANTHROPIC RELATED.
```

Example of a good description:

```markdown
Adds a team setup for running Claude Code locally inside a Docker Sandbox, so infra engineers can let an agent work autonomously without giving it their machine.

* **Isolation:** the agent only sees the repos you mount and can only reach an allow-listed set of hosts.
* **Credentials stay on the host:** GitHub access is injected by the sandbox proxy, so tokens never enter the sandbox.
* **Team defaults:** shared Claude settings, approved MCP connectors, and the infra toolchain (Terraform/OpenTofu, AWS, Kubernetes tooling) come preinstalled.
* **One-command launch** for one or more repos, with tests that verify a running sandbox.

Setup is in `sbx/README.md`, goals in `sbx/REQUIREMENTS.md`.
```

## Branch Operations

- `git checkout -b <branch-name>` - Create and switch to a new branch
- `git branch` - List branches or check current branch
