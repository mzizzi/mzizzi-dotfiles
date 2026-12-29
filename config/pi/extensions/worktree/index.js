import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { createSessionSwitcher } from "./background.js";
import { ensureWorktree } from "./create.js";
import {
  checkDestination,
  inspectCheckout,
  isDirty,
  sameCheckout,
} from "./git-worktree.js";
import { removeWorktree } from "./remove.js";
import {
  batchRefusal,
  checkArguments,
  registerWorktreeTools,
} from "./tools.js";
import { prepareReplacement, returnPoint } from "./transition.js";

const COMMAND = "mzizzi-worktree-transition";
const clean = (text) =>
  stripVTControlCharacters(String(text))
    .replace(/[\x00-\x1f\x7f-\x9f]/g, " ")
    .slice(0, 4000);
const result = (text, details = {}, terminate = false) => ({
  content: [{ type: "text", text }],
  details,
  ...(terminate ? { terminate: true } : {}),
});

async function finishSwitch(fresh, intent, next) {
  const current = await inspectCheckout(fresh.cwd);
  if (
    intent.cancelled ||
    !next.matches(fresh.sessionManager) ||
    fresh.cwd !== intent.destinationCwd ||
    !sameCheckout(current, intent.target)
  ) {
    // Later switch guards can accept input after Pi copies the transcript.
    if (fresh.isIdle() && !fresh.hasPendingMessages()) {
      const back = await fresh.switchSession(intent.sourceSession);
      if (!back.cancelled) return next.discardUnused();
    }
    fresh.ui.notify(
      `Switch interrupted. Current directory: ${fresh.cwd}`,
      "warning",
    );
    return;
  }
  let content = `${intent.operation === "exit" ? "Returned to" : "Entered worktree"}: ${fresh.cwd}`;
  if (intent.remove) {
    try {
      await removeWorktree(fresh.cwd, intent.current);
      content += `\nRemoved worktree: ${intent.current.root}. No branches deleted.`;
    } catch (error) {
      content += `\n${clean(error.message)}`;
    }
  }
  await fresh.sendMessage(
    { customType: "mzizzi-worktree-completed", content, display: true },
    { triggerTurn: true },
  );
}

/** @param {import("@earendil-works/pi-coding-agent").ExtensionAPI} pi */
export default function worktree(
  pi,
  loadHost = () => import("@earendil-works/pi-coding-agent"),
) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;
  const switchSession = createSessionSwitcher(pi);
  let pending;
  let retired = false;
  let undeliveredInputs = 0;
  const unseenMessages = [];
  let initialUser = false;
  let dispatchTimer;

  function cancel() {
    clearTimeout(dispatchTimer);
    dispatchTimer = undefined;
    if (pending) pending.cancelled = true;
    if (pending?.phase !== "checking") pending = undefined;
  }

  function hasUnprocessedInput(ctx) {
    return (
      undeliveredInputs > 0 ||
      unseenMessages.length > 0 ||
      ctx.hasPendingMessages()
    );
  }

  pi.on("input", (_event, ctx) => {
    cancel();
    // Input hooks can still be running before Pi puts anything in its queue.
    if (!ctx.isIdle()) undeliveredInputs++;
  });
  pi.on("before_agent_start", (event) => {
    initialUser = event.messageType === "user";
    cancel();
  });
  pi.on("message_end", ({ message }, ctx) => {
    if (message.role === "custom") cancel();
    if (message.role !== "user") return;
    if (initialUser) {
      initialUser = false;
      return;
    }
    cancel();
    if (!ctx.isIdle()) {
      if (undeliveredInputs > 0) undeliveredInputs--;
      unseenMessages.push(message);
    }
  });
  pi.on("context_with_system", ({ messages }) => {
    // Pi delivers steering after turn_start. Only acknowledge it in the
    // request that includes it, not when it leaves the queue.
    if (!unseenMessages.length) return;
    const lastReply = messages.findLastIndex((m) => m.role === "assistant");
    const users = messages
      .slice(lastReply + 1)
      .filter((m) => m.role === "user");
    if (isDeepStrictEqual(users.slice(-unseenMessages.length), unseenMessages))
      unseenMessages.length = 0;
  });
  pi.on("tool_call", (event, ctx) => {
    const reason = batchRefusal(event, ctx.sessionManager);
    if (reason) return { block: true, reason };
    if (pending) cancel();
  });
  pi.on("user_bash", cancel);
  pi.on("session_before_fork", cancel);
  pi.on("session_before_tree", cancel);
  pi.on("session_before_switch", async (event, ctx) => {
    const intent = pending;
    if (!intent?.file || event.targetSessionFile !== intent.file) {
      cancel();
      return;
    }
    try {
      const { source, target } = await checkDestination(
        ctx.cwd,
        intent.destinationCwd,
        { rootOnly: intent.destinationCwd !== intent.originalCwd },
      );
      if (
        !sameCheckout(source, intent.current) ||
        !sameCheckout(target, intent.target)
      )
        throw new Error("Checkout changed before the switch.");
      if (pending !== intent || hasUnprocessedInput(ctx))
        return { cancel: true };
    } catch (error) {
      intent.reason = clean(error.message);
      return { cancel: true };
    }
  });
  pi.on("session_shutdown", (event) => {
    if (!pending?.file || event.targetSessionFile !== pending.file) cancel();
    retired = true;
  });

  async function schedule(operation, params, signal, ctx) {
    signal?.throwIfAborted();
    if (ctx.mode !== "tui" || !ctx.hasUI)
      throw new Error(
        "Worktree switching needs an interactive parent session.",
      );
    const sourceSession = ctx.sessionManager.getSessionFile();
    if (!sourceSession)
      throw new Error("Worktree switching needs a persisted conversation.");
    if (pending) throw new Error("A worktree switch is in progress.");
    if (hasUnprocessedInput(ctx))
      throw new Error(
        "Queued or new input prevents a worktree switch. Finish that input, then retry.",
      );
    checkArguments(operation, params);
    const intent = { phase: "checking", operation, sourceSession };
    pending = intent;
    const checkInput = () => {
      if (intent.cancelled || hasUnprocessedInput(ctx))
        throw new Error("New input cancelled the switch.");
    };
    let created = "";
    try {
      const point = await returnPoint(ctx, signal);
      if (operation === "exit" && !point)
        throw new Error(
          "No valid return directory. Use EnterWorktree with a path.",
        );
      checkInput();
      let destination = point;
      if (operation === "enter" && params.name !== undefined) {
        destination = await ensureWorktree(
          ctx.cwd,
          params.name,
          signal,
          checkInput,
        );
        if (destination.createdBranch)
          created = `Created ${destination.destinationCwd} on ${destination.createdBranch}. `;
      } else if (
        operation === "enter" &&
        params.path !== point?.destinationCwd
      ) {
        destination = await checkDestination(ctx.cwd, params.path, { signal });
      }
      const { source, target, destinationCwd } = destination;
      const currentCwd = await realpath(ctx.cwd);
      if (currentCwd === destinationCwd)
        return result(`Already in ${currentCwd}`, { cwd: currentCwd });
      const dirty = await isDirty(target.root, signal);
      signal?.throwIfAborted();
      checkInput();
      Object.assign(intent, {
        id: randomUUID(),
        phase: "scheduled",
        current: source,
        target,
        originalCwd: point?.destinationCwd ?? currentCwd,
        origin: point?.target ?? source,
        destinationCwd,
        remove: operation === "exit" && params.action === "remove",
      });
      return result(
        `${created}Worktree switch scheduled for ${destinationCwd}; still in ${currentCwd}.`,
        {
          transitionId: pending.id,
          destinationCwd,
          dirty,
        },
        true,
      );
    } catch (error) {
      if (created) throw new Error(created + error.message, { cause: error });
      throw error;
    } finally {
      if (intent.phase === "checking") pending = undefined;
    }
  }

  registerWorktreeTools(pi, async (...args) => {
    try {
      return await schedule(...args);
    } catch (error) {
      throw new Error(clean(error.message));
    }
  });

  pi.on("agent_settled", (event, ctx) => {
    if (event.aborted || hasUnprocessedInput(ctx)) cancel();
    undeliveredInputs = 0;
    unseenMessages.length = 0;
    if (pending?.phase !== "scheduled") return;
    pending.phase = "settled";
    pi.sendUserMessage(`/${COMMAND} ${pending.id}`, {
      expandPromptTemplates: true,
    });
  });

  pi.registerCommand(COMMAND, {
    description: "Complete a worktree switch",
    handler: async (args, ctx) => {
      const intent = pending;
      if (!intent) return;
      if (intent.phase === "settled" && args.trim() === intent.id) {
        intent.phase = "draining";
        // Pi must drain later input in the source session before switching.
        dispatchTimer = setTimeout(() => {
          dispatchTimer = undefined;
          if (pending !== intent || retired) return;
          intent.phase = "ready";
          pi.sendUserMessage(`/${COMMAND} ${intent.id} commit`, {
            expandPromptTemplates: true,
          });
        }, 0);
        return;
      }
      if (intent.phase !== "ready" || args.trim() !== `${intent.id} commit`)
        return;
      intent.phase = "switching";
      try {
        await ctx.waitForIdle();
        const { SessionManager } = await loadHost();
        if (pending !== intent || retired || hasUnprocessedInput(ctx)) return;
        const next = prepareReplacement(
          SessionManager,
          ctx.sessionManager,
          intent,
        );
        intent.file = next.file;
        const switched = await switchSession(
          ctx,
          next.file,
          async (fresh) => {
            try {
              await finishSwitch(fresh, intent, next);
            } catch (error) {
              fresh.ui.notify(
                `Worktree switch interrupted: ${clean(error.message)}. Current directory: ${fresh.cwd}`,
                "warning",
              );
            }
          },
          {
            remove: intent.remove,
            cancelled: () =>
              retired || pending !== intent || hasUnprocessedInput(ctx),
          },
        );
        if (!switched.cancelled || retired) return;
        await next.discardUnused();
        if (pending === intent)
          throw new Error(
            switched.reason ?? intent.reason ?? "Switch cancelled.",
          );
      } catch (error) {
        if (retired) throw error;
        if (pending === intent) {
          cancel();
          pi.sendMessage(
            {
              customType: "mzizzi-worktree-failed",
              content: `Still in ${ctx.cwd}. ${clean(error.message)}`,
              display: true,
            },
            { triggerTurn: true },
          );
        }
      } finally {
        if (pending === intent) pending = undefined;
      }
    },
  });
  pi.registerCommand("worktree-status", {
    description: "Show the current directory and worktree return directory",
    handler: async (_args, ctx) => {
      const point = await returnPoint(ctx);
      ctx.ui.notify(
        `Current: ${ctx.cwd}\nReturn: ${point?.destinationCwd ?? "none"}`,
        "info",
      );
    },
  });
}
