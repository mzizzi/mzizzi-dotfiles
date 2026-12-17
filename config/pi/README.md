# Pi extensions

For extensions managed by setup, put `.js` files, `.ts` files, or directories with a Pi entry point such as `index.js` under `extensions/`. Keep supporting files inside each extension's directory.

The sandbox kit links these extensions on every boot. To install them manually or add a new extension during a session, run from the repo root:

```sh
bash sandbox/agent-lab/bin/setup-pi.sh
```

Run `/reload` in Pi after setup or code changes. The setup script keeps unrelated installed extensions.

## Structured output for scripts

Setup links `extensions/structured-output.js` with the other extensions. Pi discovers it automatically. In print and JSON modes, pass the schema and output paths to enable structured output. Supplying only one fails before the first model request. With neither, the extension leaves the prompt and tools alone, including any `structured_output` tool from `pi-subagents`. See `pi --help` for options.

For an isolated script, disable extension discovery and load only the installed file. Run this from a directory with a `README.md`:

```sh
dir=$(mktemp -d) &&
echo '{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"],"additionalProperties":false}' > "$dir/schema.json" &&
pi -p --no-session --no-extensions \
  --extension "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions/structured-output.js" \
  --tools read,structured_output \
  --structured-output-schema "$dir/schema.json" --structured-output-file "$dir/result.json" \
  'Summarize README.md. Finish with structured_output.' && cat "$dir/result.json"
```

To use normal discovery instead, omit `--no-extensions` and `--extension` with its path. If you restrict tools, include `structured_output`.

Use a trusted, self-contained draft 2020-12 JSON Schema with `type: "object"` at the root. Your provider must accept it as tool parameters. The model must call `structured_output` alone. Pi validates first and may coerce values. Ajv then checks the original arguments. Both checks must pass. The model can retry invalid calls; success ends the run without another model turn.

Use strings for large identifiers. Both the schema and the submission reject integers outside JavaScript's safe range. Decimal `multipleOf` checks tolerate floating-point rounding, so use integer minor units for exact amounts.

Choose a new output path in an existing directory that supports hard links. Check the exit status before reading the file, not stdout. Bad configuration, a write failure, or no valid submission gives a nonzero status. The extension never replaces an existing file.

## Mzizzi Pi package

The repository root is a Pi package. On every start, agent-lab and the SimRacing devcontainer run `setup-pi.sh`, which installs the root dependencies with `npm ci` only when they are missing or out of date, so a start without network keeps the installed rules loader, and registers the checkout with `pi install <checkout>`. Pi then loads the package from the working tree, so it matches whatever the checkout holds. The devcontainer fast-forwards its dotfiles clone before setup. The script also links the local extensions described above.

The `pi-code` dependency supplies the Claude rules extension; the manifest loads only that extension. Pi loads the skills directly. To discover the `mzizzi.*` agents, the profile also needs the separately installed `pi-subagents` extension. This package does not install it.

Unscoped rules from `~/.claude/rules/` (or the configured Claude directory) and from an approved project's `.claude/rules/` can reach the first model request. Approval persists as Pi project trust. An undecided project is not approved by a headless run.

For a scoped rule, the initial request lists the rule file and its path pattern, not the rule text. A successful native `read`, `edit`, or `write` on a matching path adds the rule text to the tool result. Read an existing file before editing it. Before creating a file or using Bash, read the matching rule file directly. The loader does not enforce rules before a tool runs.

## Main-session delegator

Setup seeds Pi's `APPEND_SYSTEM.md` from the rendered `mzizzi.delegator` prompt if the profile does not already have an append file. Once created, the file is yours to edit; setup does not overwrite it. Run `/reload` after changing it. A trusted project's `.pi/APPEND_SYSTEM.md` takes precedence.

Fresh `pi-subagents` workers use their own prompts without the append file. A forked worker still inherits the parent's prompt. Use fresh context when workers should not get the delegator instructions.

## Attention Control

`extensions/attention-control/style.md` is the complete, repo-managed Pi style. Edit it directly; the extension adds it to the system prompt automatically. No external checkout, host mount, generated prompt, or text filter is needed. The copy retains its upstream license and attribution in the extension directory.

Task tracking is opt-in for explicit requests or long-horizon work that needs persistent state across substantial phases or interruptions. Questions, short investigations, small edits, and routine edit-and-test work do not need task tools.

The extension also adds a hidden reminder before each model request, including after tool calls. The reminder follows the conversation without changing existing messages or saved session history. It reinforces the style; it does not enforce response length.

Style and extension changes take effect on `/reload`. If an older sandbox has an append file that contains only the former generated Attention Control style, move it aside and rerun setup. The extension adds its own style once the old copy is gone.

## Tasks

`extensions/tasks/` vendors a minimal task tracker from [tintinweb/pi-tasks](https://github.com/tintinweb/pi-tasks). It registers `TaskCreate`, `TaskList`, `TaskGet`, and `TaskUpdate`, with dependency warnings and a task widget above the editor. `/tasks` shows the full list.

Pi session history stores tasks on the active branch. Resume, reload, fork, tree navigation, and compaction retain the corresponding state. New sessions start empty. No separate task files, npm packages, background processes, or subagent extension are needed.

Completed tasks remain until `TaskUpdate` removes them with `status: "deleted"`. A hidden reminder includes unfinished tasks before each model request. The widget shows up to five tasks; the reminder includes up to ten. See `extensions/tasks/UPSTREAM.md` for source attribution, limits, and omitted features.

Do not load upstream `pi-tasks` alongside this extension; their tool names overlap. The existing setup command installs all local extensions.

## Cron

`extensions/cron/` adds `CronCreate({cron, prompt, recurring = true})`, `CronList({})`, and `CronDelete({id})`, with the same parameters as Claude's tools. A job sends its prompt to the session that created it. Schedules use 5-field cron in local time, parsed by [croner](https://github.com/Hexagon/croner). `recurring: false` runs the prompt once, at the next match, and deletes the job.

A prompt appears as a user message. `/skill:name`, prompt templates, and extension commands work in it; built-in commands such as `/compact` do not.

- **Busy session:** A due prompt waits until the session has been idle for about a second. Each job has at most one waiting prompt, and its runs that come due during the wait are skipped. Jobs that are due together run one turn at a time.
- **Reload and resume:** Pi session entries store the jobs by session ID, so `/reload` and resuming the same session restore them. `/tree` does not change them.
- **Pi closed:** Jobs do not run. On resume, a recurring job continues at its next match. A one-shot job whose time passed does not run; Pi shows a warning with its prompt and deletes it.
- **New sessions, forks, and subagents:** These start with no jobs. Runs without a UI (`pi -p`, JSON mode) cannot create jobs and do not run saved ones.
- **Worktree switches:** `EnterWorktree` and `ExitWorktree` replace the session, so its jobs stop, including a waiting prompt. Create them again after the switch. The old session keeps its saved jobs and runs them if you resume it. A prompt that starts before a switch finishes cancels the switch, like other new input.
- **Limits:** A session holds up to 50 jobs. After system sleep or a clock change, a due prompt can be up to a minute late. Two Pi processes that open the same session both run its jobs.

`setup-pi.sh` installs croner with the root dependencies and links the extension.

## Worktrees (interactive pilot)

`extensions/worktree/` adds `EnterWorktree({path})` and `ExitWorktree({action:"keep"})`. It enters existing registered worktrees, including dirty and detached checkouts. The tool schemas advertise only these supported arguments; `name`, removal, and discard requests remain unsupported. It never creates, cleans, or removes a checkout or branch. Git policy stays in the skills.

Use a persisted interactive parent session. Call each transition alone. Finish all child work, interviews, and pending results before switching. Confirm that condition in the dialog. If pi-subagents reveals live work, choose **Stay**, not Take or Leave. The extension cannot enumerate every child; unattended or live-child switching is unsupported.

Pi replaces the runtime and copies the active conversation, tasks, and compaction history into a new session at the destination. The session ID/file changes. A tool result of **scheduled** is not success: continuation starts only after the fresh runtime checks its cwd and source transcript. Destination settings, instructions, and resources reload under normal project trust. Keep the extension and active skill sources at stable user-level paths.

Exit returns to the exact first-entry cwd, including a subdirectory. Path hops retain that first origin; there is no nesting stack. A review started from a feature worktree must return by path to that feature worktree, not unconditionally exit. Implementation does not automatically exit.

### Cancellation and recovery

New input normally cancels the pending switch in the source session. The settled command returns before a deferred dispatch starts replacement, so accepted settlement input reaches its hooks first. Shutdown cancels that dispatch. The extension blocks mixed tool batches, other tools, and `!`/`!!` while pending. It also checks the source transcript before allowing destination continuation. Pi has no atomic queue/switch API: late cancellation during another extension's switch guard can leave a prepared destination runtime. That runtime blocks tools and does not continue the skill. No automatic rollback is available after teardown.

1. Run `/worktree-status` to see native cwd, state, and source/destination session paths.
2. In a source session with pending state, run `/worktree-cancel` before retrying. Reload/crash never replays an intent automatically.
3. If replacement failed, restart with `pi --session <source-session-file>` from the error. Keep both transcripts until recovery completes.

Use the replacement session path to resume work. Directory-scoped `--continue` in the old checkout can select the pre-switch conversation. Conflicting `/tree` state or missing checkout identity blocks transitions; resume a known session rather than guessing the origin. Shutdown never removes worktrees.

This is cwd switching, not filesystem isolation. Absolute paths, custom tools, fixed-scope MCP servers, and remote services can still access elsewhere. Trusted extension hooks can run before tool guards. The tools do not add Claude permission escalation, preapproval, sandboxing, or worktree hooks.

### Compatibility and checks

Host contract tests target Pi 1.6.1. The skill pilot uses pi-subagents 0.87.0 and the local task extension. Test newer versions before relying on them. Linux is the checked platform. Native Windows/Git Bash checks are outside the current sandbox scope.

Real-host tests use a local scripted provider, disposable repositories, and Pi's actual runtime/file loader. They cover mixed batches, replacement, relative tools, tasks/history, dirty/detached paths, source subdirectories, path hops, queues, and failures. They make no model requests.

Linux pseudo-terminal tests run the real CLI with isolated profiles and a scripted provider. They check entry/return dialogs, late terminal input without false completion, and a native child/supervisor request and reply after entry. A real stdio MCP fixture checks its cwd, shutdown, and reconnection after entry, a dropped connection, and return. These bounded checks do not prove every terminal race, arbitrary MCP behavior, or full model-driven skill parity.

## Tests

Run from the repository root:

```sh
node --test config/pi/tests/*.test.mjs sandbox/agent-lab/tests/*.test.mjs
```

Worktree and cron runtime tests find the installed `pi` CLI. Without Pi they report a skip; set `PI_WORKTREE_HOST` to its `dist/index.js` to check another installation. An explicit invalid host path fails the suite.

The structured output tests run the installed `pi` CLI with a local scripted provider. They skip without Pi or the root dependencies. Cron tests that use croner also need the root dependencies. Install them with `npm ci --omit=dev --legacy-peer-deps`.

The opt-in Claude rules package test needs `pi` on `PATH`, Python 3 with pseudo-terminal support, GitHub and npm access, and a full candidate commit SHA. For rollout verification, use the installed Pi in each target environment. A standalone install of the same version does not count.

```sh
PI_CLAUDE_RULES_CANDIDATE='<candidate-sha>' node --test config/pi/tests/claude-rules-package.test.mjs
```

For an unpublished commit, also set `PI_CLAUDE_RULES_CHECKOUT` to a separate disposable Git checkout whose `HEAD` is the candidate. The test rewrites the Git clone URL in its temporary home without changing the package source in Pi settings. The CLI and its SDK use disposable homes, profiles, and projects. Only the scripted provider receives model requests.
