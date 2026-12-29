---
name: implement-plan
description: Implement an existing plan or selected phases, then review correctness, quality and comments. Use when asked to build or execute a plan, including a plan directory followed by "go".
argument-hint: <plan directory or plan.md> [subset to implement, e.g. "phase 1"]
allowed-tools: Read, Grep, Glob, Edit, Write, Bash, Agent, AskUserQuestion, Skill, EnterWorktree, TaskCreate, TaskUpdate, TaskList
disable-model-invocation: false
user-invocable: true
---

## Step 0: Resolve the plan and scope

Use the named Markdown file or the directory's `plan.md`. If `plan.md` is absent, find the plan by content. Ask if ambiguous. Read the full plan and check sibling documents for referenced decisions.

Implement only the requested `### Implementation Phase <N>` sections, or the whole plan if unspecified. State the scope in one line before proceeding.

## Step 1: Prepare the feature branch

```text
Skill(skill: "prepare-feature-branch", args: "<plan directory>")
```

Use the prepared checkout and the absolute path to its plan document for every phase, review and follow-up.

## Step 2: Track the work

Create one task per selected phase, then one for review and one for the summary. Chain them in plan order. Use phase titles and link to the plan. Omit `fix-all` arguments from the review task.

Work one task at a time. For each task this run creates, including `fix-all` tasks, call `TaskUpdate` with `status: "completed"` on completion, then `status: "deleted"` on the same ID before starting the next task.

Complete already-satisfied phases and explain why in the summary. Only stop early for a blocker: record it on the task and leave that task and later ones pending. Leave unrelated tasks alone.

## Step 3: Implement

- Use the `mzizzi:standard` agent for a phase that is large or independent. Implement small phases directly. Ask subagents to hand off to a fresh agent after 250k tokens.
- Follow the plan's intent and local code conventions. Correct mistakes or use a clearly better approach. Record deviations for Step 5.
- Write the tests the plan names. Check each meaningful change as you go.
- Leave the implementation uncommitted on the Step 1 branch for review.

## Step 4: Review the working tree

```text
Skill(skill: "fix-all", args: "--plan <plan document path> --strictness=high --apply=all")
```

Read each pass's report. Address unavailable reviews, failed checks and disputed edits before summarizing.

## Step 5: Report

- Name the plan, scope, feature branch and worktree path if applicable. Leave the checkout active for review or PR work.
- Summarize what changed, deviations and reasons, and any remaining phases.
- Report correctness and quality separately: findings, fixes and deferrals. Say what the comments pass cut. Explain any unavailable pass.
- List checks run and results. Include failure output. Never claim an unrun check passed.
- Always include **Follow-ups added this round**. Give each new plan follow-up's title and one-line summary, or say "No follow-ups added this round".

Before sending, complete and delete the summary task. Run `TaskList` and delete only remaining completed tasks from this run.
