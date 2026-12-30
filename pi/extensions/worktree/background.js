import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const STAY = "Stay here";
const TAKE = "Switch and take the work";
const CHOICES = [STAY, TAKE, "Switch and leave the work here"];
const GUARD_TITLE =
  /^pi-subagents: switch sessions\?\n\nBackground subagent work in this session:(?:\n  ([1-9]\d*) runs? queued or running)?(\n  Nested subagents still running)?(\n  Undelivered results)?(\n  Questions awaiting a reply)?$/;
const ACTIVE = new Set(["queued", "running"]);
const TERMINAL = new Set([
  "complete",
  "failed",
  "partial",
  "paused",
  "stopped",
  "rejected",
]);
const STATUS_TIMEOUT_MS = 500;
const UNKNOWN_STATUS = "Could not verify pi-subagents status";
const switching = new WeakSet();

async function readStatus(pi) {
  const requestId = randomUUID();
  let unsubscribe;
  let timeout;
  try {
    const reply = await new Promise((resolve) => {
      unsubscribe = pi.events.on(
        `subagents:rpc:v1:reply:${requestId}`,
        resolve,
      );
      timeout = setTimeout(resolve, STATUS_TIMEOUT_MS);
      // Request a line so the executor checks for foreground work.
      pi.events.emit("subagents:rpc:v1:request", {
        version: 1,
        requestId,
        method: "status",
        params: { lines: 1 },
      });
    });
    if (
      reply?.version === 1 &&
      reply.requestId === requestId &&
      reply.success === true
    )
      return reply.data;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
    unsubscribe?.();
  }
}

function inspectStatus(data, remove) {
  const { details, asyncSnapshot: snapshot } = data ?? {};
  if (details?.mode === "management")
    return { reason: "Foreground subagent work would stop on replacement" };
  if (
    details?.mode !== "single" ||
    snapshot?.kind !== "pi-subagents.async-status-snapshot" ||
    snapshot.version !== 1 ||
    !Array.isArray(snapshot.runs) ||
    snapshot.omitted?.runs !== 0 ||
    snapshot.omitted.byteLimitExceeded !== false ||
    snapshot.runs.some(
      (run) =>
        (run?.kind !== "subagent" && run?.kind !== "workflow") ||
        (!ACTIVE.has(run.state) && !TERMINAL.has(run.state)),
    )
  )
    return { reason: UNKNOWN_STATUS };

  const active = snapshot.runs.filter((run) => ACTIVE.has(run.state));
  if (active.some((run) => run.kind === "workflow"))
    return { reason: "An active subagent workflow would stop on replacement" };
  if (remove && active.length)
    return { reason: "Background subagents may still be using the worktree" };
  return { active: active.length };
}

function retry(reason) {
  if (reason === UNKNOWN_STATUS)
    return `${reason}. Check the installed pi-subagents version and RPC support, then retry.`;
  return `${reason}. Wait for subagent work and result delivery to finish, then retry the worktree switch`;
}

export function createSessionSwitcher(pi) {
  let advertisedSession;
  pi.events?.on("subagents:rpc:v1:ready", (event) => {
    advertisedSession = event.session?.sessionFile;
  });
  return (ctx, file, withSession, options) =>
    switchWithBackgroundWork(pi, ctx, file, withSession, {
      ...options,
      advertised:
        !!advertisedSession &&
        advertisedSession === ctx.sessionManager.getSessionFile(),
    });
}

async function switchWithBackgroundWork(
  pi,
  ctx,
  file,
  withSession,
  { remove = false, advertised = false, cancelled = () => false } = {},
) {
  if (ctx.hasUI === false)
    return {
      cancelled: true,
      reason: "Worktree switching needs an interactive session",
    };
  const ui = ctx.ui;
  if (switching.has(ui))
    return {
      cancelled: true,
      reason: "A worktree switch is already in progress",
    };
  const scope = new AsyncLocalStorage();
  const originalSelect = ui.select;
  let refusal;
  async function select(...args) {
    const [title, options, opts] = args;
    const guard = typeof title === "string" && GUARD_TITLE.exec(title);
    if (
      !scope.getStore() ||
      ui.select !== select ||
      !guard ||
      guard[0] !== title ||
      !guard.slice(1).some(Boolean) ||
      !Array.isArray(options) ||
      options.length !== CHOICES.length ||
      !CHOICES.every((choice, index) => options[index] === choice)
    )
      return originalSelect.apply(this, args);

    if (opts?.signal?.aborted) return STAY;
    const status = inspectStatus(await readStatus(pi), remove);
    const [, runs, nested, results, questions] = guard;
    refusal = status.reason;
    if (!refusal && results)
      refusal = "Subagent results have not been delivered";
    if (!refusal && (nested || questions))
      refusal =
        "Nested subagent work or supervisor questions are still pending";
    if (!refusal && (!runs || status.active !== Number(runs)))
      refusal = "Could not verify that all background runs are transferable";
    return refusal || opts?.signal?.aborted || cancelled() ? STAY : TAKE;
  }
  switching.add(ui);
  try {
    // Detached foreground work can exist without a native guard prompt.
    if (advertised) {
      const { reason } = inspectStatus(await readStatus(pi), remove);
      if (reason) return { cancelled: true, reason: retry(reason) };
    }
    if (cancelled()) return { cancelled: true };
    ui.select = select;
    const result = await scope.run(true, () =>
      ctx.switchSession(file, { withSession }),
    );
    return result.cancelled && refusal
      ? { ...result, reason: retry(refusal) }
      : result;
  } finally {
    if (ui.select === select) ui.select = originalSelect;
    switching.delete(ui);
  }
}
