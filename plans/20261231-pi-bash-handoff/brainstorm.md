# Pi Bash handoff — Brainstorm

## The idea

The CMP audit stopped at 32 of 126 views. Pi never reported the failure because the command ran outside its control.

Let the user continue the conversation while a slow Bash command runs. Keep the same process, notify the agent when it finishes and stop hung jobs without periodic model calls.

## Decisions

### One job manager

- **Question:** Do we need another dependency?
- **Decision:** Add a companion extension to `mzizzi-dotfiles`. It controls handoff and deadlines. Keep `@aliou/pi-processes` for background jobs, logs, cancellation and completion notices. No fork or new dependency.
- **Why:** **Checked:** [The installed manager](https://github.com/mzizzi/mzizzi-dotfiles/pull/29) can take over a running process. It lacks automatic handoff and runtime limits. A second manager would split job history and controls.

### Which commands qualify

- **Question:** When may Bash return before the command finishes?
- **Decision:** Only for direct agent calls to built-in Bash in an interactive POSIX terminal. Leave user shell commands, nested calls such as `codemode`, custom tools and other modes alone. Preserve normal foreground output, cancellation and structured results.
- **Why:** **Checked:** Pi distinguishes direct calls from nested ones. A script that expects an exit code could start its next step too early if it receives a job ID instead.

### When to hand off

- **Question:** What if a command takes longer than expected?
- **Decision:** Move it to the background after **120 seconds**, or earlier with `Ctrl+Shift+B`. If several commands qualify, let the user choose. If the manager declines or fails to respond, warn once and keep the command in the foreground. Never restart it.
- **Why:** Short commands need no job entry. A shortcut frees the conversation sooner when the user already knows the command will take a while. A restart could repeat side effects.

### How long a job may run

- **Question:** Can the agent give a slow job more time?
- **Decision:** Allow **10 minutes from handoff**. Before expiry, the agent can increase that job's total allowance to at most **60 minutes from handoff**. An explicit Bash timeout always stops the command at its original deadline, measured from launch. These handoff limits do not apply to jobs started explicitly with `process start`.
- **Why:** A deadline stops unattended hangs. A total allowance prevents repeated extensions from accumulating indefinitely. Long-lived services need a deliberate start.

### What the user and agent see

- **Question:** How can both follow the job without polling?
- **Decision:** Show the shortcut while available and the live job count in the footer. At handoff, report **running**, the job ID, the effective deadline and how to extend it. Point to `/ps` and `/ps:logs <id>`. Flag incomplete or reordered output from before handoff.
- **Why:** **Checked:** The existing footer can show job status. The manager keeps only a limited history from before handoff and cannot preserve ordering across output streams.

### How jobs end

- **Question:** What happens on completion, expiry or session change?
- **Decision:** Notify the agent of the actual outcome without requesting a second turn for the same result. At the deadline, stop the job. If the stop is uncertain, say it may still run and show how to check or stop it. Preserve notices through compaction. Keep jobs and notices within their original session, including cleanup on reload or exit.
- **Why:** **Checked:** The manager can record a stop without prompting the agent. A stop request alone does not prove the job ended. **Not checked:** End-to-end behavior in a live Pi session.
