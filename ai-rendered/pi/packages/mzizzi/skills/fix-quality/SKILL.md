---
name: fix-quality
description: Review a change for reuse, simplification, proportionality, efficiency, altitude, and language, then apply the contained cleanups and defer the rest. Quality only, not correctness bugs. Use when the user wants a change tidied up before merging or asks what could be simplified.
disable-model-invocation: false
---

Resolve `<skill-dir>` to this skill's absolute directory.

# Fix quality

Orchestrate a multi-angle quality review of a change, then act on what it finds: apply the contained cleanups, defer the invasive ones, and report both.

**You apply; the review agents don't.** The agents launched in step 4 are strictly read-only. Every change to the working tree happens in step 6, after step 5's filtering, and by you.

Steps 3 onward pass file paths to sub-agents. Resolve the absolute path of this skill's directory first (the directory holding this `SKILL.md`) and use it wherever `<skill-dir>` appears below — sub-agents can't find these files from a relative path.

## 1. Resolve the target and read its changes

Parse `--base`, `--plan` and `--apply`. State the resolved target, then get the diff. The target is `git diff --merge-base <ref>` plus untracked files (`git ls-files --others --exclude-standard`; a new file's whole content counts as added). `<ref>` is `HEAD` when `--base` is omitted.

If the diff is empty, say so and stop.

**`--plan <path>`** is optional. Given one, step 2 reads it and step 7 writes deferred findings into it instead of leaving them in the report.

**`--apply=all`** makes step 6 apply the invasive proposals too, instead of deferring them.

**`--apply=none`** skips steps 6 and 7: nothing is written, including to `--plan`, and everything surviving step 5 is reported as deferred.

Write the diff to a file in a temp directory outside the repo — never the working tree, where it would land in the very diff under review — and keep the path. Sub-agents read it there rather than receiving it through you.

## 2. Separate requirements from implementation choices

Do this once, here — agents that each read the config files duplicate the work and can reach different conclusions about the same rule.

- **Context instructions** — read applicable global and project `AGENTS.md` or `CLAUDE.md` files, including ancestor directories of changed files. Respect each file's scope.
- **Tooling** — linter, formatter, and type-checker configs, plus rules already disabled in the changed files. A rule the repo has turned off is a decision, not an oversight.
- **The surrounding code** — how neighbouring modules name things, structure errors, and organize helpers. Local idiom beats a general best practice you'd apply on a blank page.
- **The plan document, if `--plan` was given** — read it in full. It says what the change is for and why. Put that intent in the brief, so agents judge the code against what it was meant to do. It is background, not a list of things that cannot change.

Write a short brief next to the diff. Open with the diff's `--stat` summary. State the required outcome and guarantees, even without a plan. Quote applicable rules. Keep the brief's path for the reviewers and the verification commands for step 6.

Only exclude alternatives that conflict with an explicit user decision or a technical requirement. Cite the instruction or evidence for each constraint. Leave implementation choices open to challenge. For example, supporting two platforms does not require two implementations.

## 3. Size the change and pick the fan-out shape

Look at the file count and changed lines in the brief's stat summary.

Sharding stops an agent skimming a large diff once it has found a few examples, but it only works on angles whose findings are local to the files they're looking at:

- **Reuse, simplification, efficiency, language** shard cleanly. Split the changed files into groups small enough that one agent can read every file in its group _and_ the surrounding context carefully. Group by directory or module, so each agent sees related code together.
- **Proportionality shards too, but wants smaller groups.** It works unit by unit rather than scanning, so it costs more per file and degrades when overloaded — size its shards down. It anchors on production code and follows each unit out to its own tests, so don't try to group test files with their subjects; that happens inside the agent.
- **Altitude never shards.** One reviewer compares the whole design with the simplest way to meet the requirements.
- **Organization never shards either.** It judges a file by its whole listing and a package by its whole directory, so a partial view hides the split or move it is looking for. One agent, whole diff, always.

Small changes need no sharding: one agent per angle. Say what shape you chose and why.

If the split would produce a lot of agents, prefer fewer, larger shards over exhaustive coverage at any cost — and say plainly in the report that shards were sized up.

## 4. Fan out

Enable `subagent` with `subagents_enable` if needed. Launch the `mzizzi.standard` agent for every angle or shard in one asynchronous parallel workflow, with fresh context and the exact prompt below. Use fewer, larger shards when needed to fit the configured launch limits; never silently drop an angle.

Write one `js workflow` block in your reply, populated with every selected angle or shard:

````markdown
```js workflow
const reports = await runs.all([
  { key: "reuse", agent: "mzizzi.standard", acceptance: { level: "none", reason: "read-only quality review" }, task: "<exact prompt below for reuse>" },
  // Add one stable key and the exact prompt for every other selected angle or shard.
]);
return reports;
```
````

Use `acceptance: { level: "none", reason: "read-only quality review" }` on every item: the review report is the result, not an acceptance attestation. Keep the exact task prompt below unchanged.

Then call `subagent({ workflow: true, async: true, options: { context: "fresh" } })` in the same reply. These are read-only reviewers in the current checkout, not concurrent writers. Do not block the parent with `async: false`. If the fan-out fails, report its exact error and missing coverage; do not apply findings from an incomplete review. Require proposals or `No material findings.` from every successful reviewer. Empty output, failed runs, cancellation, and incomplete coverage are unavailable, never clean reviews. Do not substitute an acceptance ledger for the requested report.

Each agent reviews from exactly one angle, reading its file from the `development-preferences` skill's `references/` directory: `reuse.md`, `simplification.md`, `proportionality.md`, `efficiency.md`, `altitude.md`, `organization.md`, or `language.md`.

`idiomatic-python.md` is the one conditional angle: launch an agent on it only when the changed files are Python, and skip it entirely otherwise.

Unsharded, that's one agent per angle. A sharded angle gets one agent per shard, all reading the same angle file and differing only in scope — three shards of reuse means three agents on `reuse.md`.

Send each agent exactly this prompt, filling the bracketed slots and changing nothing else. It carries wiring only — which files to read, and the inputs; what to do with them lives entirely in those files:

```text
Read <skill-dir>/references/reviewer.md and <prefs-dir>/<angle-file>, then
follow them.

The diff is in: <diff-path>

Your scope: <scope>

Repo conventions: <brief-path>
```

- `<skill-dir>` — the absolute path you resolved at the top of this file
- `<prefs-dir>` — `<skill-dir>/../development-preferences/references`, resolved to an absolute path
- `<angle-file>` — the bare filename for this agent's angle, e.g. `reuse.md`
- `<diff-path>` — the diff file from step 1
- `<scope>` — `the whole change`, or the explicit list of files in this shard
- `<brief-path>` — the brief file from step 2

If you are a sub-agent, completion does not wake you: call `bg_wait({ id: "<run ID>", stopOnAttention: false })`, and repeat it until the run has finished. Otherwise, process each completion in Step 5 without sleeping, polling, or `bg_wait`. If only the aggregate arrives, process it then and note the delayed triage.

## 5. Triage each report, then merge and rank

Do the per-report work as each result arrives; a loop that waits on the whole set is idle for the length of the slowest agent.

**As each report lands:**

- Read it and add its proposals to a running count of everything received — step 8 reconciles against that number.
- Judge each proposal on its evidence and payoff, not how many reviewers raised it. Never require consensus or give extra weight to duplicates.
- Keep findings that need edits outside the diff. Step 6 decides whether to apply or defer them.
- Take the agent's coverage as given rather than auditing it. If one says outright that something stopped it covering its scope, start the `mzizzi.standard` agent asynchronously on the missed scope with the same exact prompt and fresh context, within configured limits. If the missing coverage cannot run, report it as a blocker instead of declaring the review complete.

Drop any proposal that:

- would change observable behavior — everything downstream trades on this pass being behavior-preserving
- trades clarity for brevity, or removes an abstraction that is organizing the code
- you judge to be a false positive

**Everything from here on waits for the last report — including step 6.** Two proposals can only be compared once both exist, and an edit applied while an agent is still reading can conflict with what it comes back with. The set you wait for includes any agent you sent at missed scope.

Merge every proposal and collapse duplicates. Two angles often reach the same problem from opposite directions and describe it in different words, so judge by what a proposal would actually change rather than how it's phrased, and keep the clearest framing. Sharded angles also produce near-identical proposals against parallel code in different files — merge those into one item listing every affected location.

**Merge only when two proposals would make the same edit _for the same reason_.** Two agents landing on the same lines from different premises are two findings, not one — the same edit that answers one can leave the other's problem standing. When you do merge, note which proposals went in; step 8 asks.

Rank what survives by payoff — how much duplication, waste, or future maintenance it removes — breaking ties toward the smaller, more contained edit. Rank across all angles together, not per angle.

A short list is a fine outcome: a few high-confidence items beat a long list of style preferences.

## 6. Apply what's contained

**Skip under `--apply=none`.**

Split the ranked list by the effort rating each proposal carries:

- **trivial** and **contained** — apply them now. Handing one back as a to-do costs the author more than making the edit did.
- **invasive** — first find the smallest edit that resolves the _problem_, which is often not the remedy the agent proposed. If that edit is contained, apply it. Defer only when the smallest edit still reaches well outside the diff or changes behavior, and record that smallest edit, not the agent's.
- **a judgment only the author can make** — ask with the available interactive question tool; if none exists, write the question with numbered options and stop for the reply, while the code is uncommitted and the author is reading. A plan choice that pins a placement or a test is this case, not a reason to defer.

Under `--apply=all`, apply the invasive ones too — it raises the size ceiling, never the bar.

When merged proposals offer variants of the same fix at different strengths, **apply the strongest and let verification arbitrate** — it runs at the end of this step regardless. Your own risk estimate is not the arbiter, and an agent that already verified the thing you're hedging against has done work you'd be discarding. Downgrading to the safer variant anyway is a step 8 disclosure, not a free call.

Apply the edits, then run the verification the step 2 brief turned up — typecheck, tests, lint, formatter. If something fails and the fix isn't immediately obvious, revert that proposal and move it to the deferred list with the failure noted.

## 7. Record what you deferred

**Skip under `--apply=none`.**

**Without `--plan`** — deferred proposals stay in the report below. Nothing is written anywhere.

**With `--plan <path>`** — hand the deferred proposals to the skill that owns the format:

Read and follow the `record-follow-ups` skill from `<skill-dir>/../record-follow-ups/SKILL.md` with arguments `<plan path> <the deferred proposals>`.

Give it each proposal's `file:line`, what the issue costs today, why you deferred it rather than applying it, and the fix you'd propose. It shapes and places the entries, dedups against what the plan already carries, and reports back what it wrote.

## 8. Report

Open with the resolved target, the fan-out shape, and a one-line assessment: how much cleanup the change wanted, and what you did about it.

Every proposal the agents returned appears exactly once across the sections below — **Applied**, **Applied in weaker form**, **Deferred**, or **Considered and rejected**. Open by stating the count you received in step 5, so the four sections visibly reconcile against it. A proposal that reaches the author in none of these states is one you dropped without deciding to.

**Applied** — ranked, one line each: `file:line`, what changed, why it was worth doing. The diff carries the detail; don't restate it. Name the verification you ran and its result, quoting any failure.

**Applied in weaker form** — fires whenever the edit you made is not one the proposing agent would recognize as its proposal: a variant it rated trivial that you applied as something smaller, half of a two-part fix, or a merged item where only one input's problem actually got solved. One line each: what was proposed, what you applied instead, and why — the same justification a rejection owes. If you merged proposals in step 5, name which ones merged and confirm the applied edit answers each of them; a merge that answers only one belongs here rather than under **Applied**.

**Deferred** — ranked, with enough for the author to act without re-deriving anything:

- **`file:line` — one-line summary of the change**
  - _Why:_ what it costs today — the convention it breaks (quote it), the complexity it adds, the work it wastes, or the readability it loses.
  - _Proposed change:_ a before/after snippet, or a precise description when it's too large to quote.
  - _Behavior:_ confirm it preserves behavior, and name anything worth double-checking.
  - _Effort:_ contained / invasive, and why it was deferred rather than applied.

If something was deferred because it broke verification, say that rather than filing it as a size call.

Close with **Considered and rejected** — what the agents spotted but you dropped in step 5, one line each with the reason. For a simpler design that changes behavior, state what it removes and any guarantee it would weaken.

Write for someone who knows this code better than you and chose the current form on purpose until shown otherwise. If the change is already clean, say so and stop; an empty result is a real one.

With `--plan`, close by naming the plan file and the follow-up titles `record-follow-ups` reported writing — or, under `--apply=none`, that the plan was left untouched.
