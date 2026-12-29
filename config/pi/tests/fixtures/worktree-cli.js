import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { response, scriptedProvider } from "./scripted-response.mjs";

async function waitForFile(path, turnSignal) {
  const timeout = AbortSignal.timeout(15_000);
  const signal = turnSignal ? AbortSignal.any([turnSignal, timeout]) : timeout;
  while (!existsSync(path)) await delay(25, undefined, { signal });
}

export default function (pi) {
  const config = JSON.parse(
    readFileSync(process.env.PI_WORKTREE_TERMINAL_CONFIG, "utf8"),
  );
  const log = (event) =>
    appendFileSync(config.events, `${JSON.stringify(event)}\n`);
  const child = process.env.PI_SUBAGENT_CHILD === "1";
  let cwd;
  let finished = false;
  let returned = false;
  pi.on("session_start", (_event, ctx) => {
    cwd = ctx.cwd;
    log({
      type: "start",
      cwd,
      child,
      pid: process.pid,
      file: ctx.sessionManager.getSessionFile(),
    });
  });
  pi.on("ui_prompt_start", (event) =>
    log({ type: "prompt", kind: event.kind, title: event.title }),
  );
  pi.on("tool_execution_end", (event) =>
    log({
      type: "tool",
      cwd,
      child,
      name: event.toolName,
      error: event.isError,
      text: event.result?.content
        ?.filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .slice(0, 5000),
    }),
  );
  pi.on("input", (event) => log({ type: "input", text: event.text }));
  pi.on("session_before_switch", async () => {
    if (!config.race) return;
    log({ type: "late-guard" });
    await new Promise((resolve) => setTimeout(resolve, 500));
  });
  if (config.transfer) {
    pi.on("turn_end", async (event, ctx) => {
      const ran = (tool) =>
        event.toolResults.some(
          (result) => result.toolName === tool && !result.isError,
        );
      if (child && ran("bash")) {
        writeFileSync(config.transfer.childReady, "");
        await waitForFile(config.transfer.parentEntered, ctx.signal);
      } else if (!child && cwd === config.source && ran("subagent")) {
        await waitForFile(config.transfer.childReady, ctx.signal);
      }
    });
  }
  pi.on("message_end", (event) => {
    if (event.message.role === "custom") {
      log({
        type: "custom",
        cwd,
        customType: event.message.customType,
        content: event.message.content,
      });
      if (event.message.customType === "mzizzi-worktree-completed") {
        returned = cwd === config.source;
        if (config.transfer && cwd === config.target)
          writeFileSync(config.transfer.parentEntered, "");
      }
    }
    if (event.message.role === "assistant") {
      const text = event.message.content
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");
      if (text.includes("TERMINAL_FIXTURE_COMPLETE")) finished = true;
    }
  });
  pi.on("agent_settled", (_event, ctx) => {
    if (finished) ctx.shutdown();
  });
  pi.registerProvider(
    "terminal-fixture",
    scriptedProvider("Local terminal fixture", (model, context) => {
      const messages = JSON.stringify(context.messages);
      const text = (text) => response([{ type: "text", text }], model);
      const call = (name, args) =>
        response(
          [
            {
              type: "toolCall",
              id: `${name}-${Date.now()}`,
              name,
              arguments: args,
            },
          ],
          model,
        );
      if (returned || messages.includes("CANCEL_TERMINAL_INPUT"))
        return text("TERMINAL_FIXTURE_COMPLETE");
      if (config.childStart) {
        const result = (name) =>
          context.messages.findLast(
            (message) =>
              message.role === "toolResult" && message.toolName === name,
          );
        if (child) {
          if (!result("bash")) return call("bash", { command: "pwd" });
          const reply = result("contact_supervisor");
          if (!reply)
            return call("contact_supervisor", {
              reason: "need_decision",
              message: "LOCAL_CHILD_REQUEST",
            });
          return text(
            `CHILD_WORKTREE_COMPLETE ${cwd} ${JSON.stringify(reply.content)}`,
          );
        }
        if (cwd === config[config.childStart] && !result("subagent")) {
          if (!result("subagents_enable")) return call("subagents_enable", {});
          return call("subagent", {
            agent: "fixture-probe",
            task: "Check cwd, ask the supervisor, and return the acknowledged result.",
            async: true,
            options: {
              context: "fresh",
              acceptance: { level: "none", reason: "read-only fixture" },
            },
          });
        }
        if (cwd === config.target) {
          const visible = context.messages
            .map((message) =>
              typeof message.content === "string"
                ? message.content
                : message.content
                    ?.filter((part) => part.type === "text")
                    .map((part) => part.text)
                    .join("\n"),
            )
            .join("\n");
          const request = visible.match(/replyTo:\s*"([a-f0-9-]{36})"/);
          if (request && !result("subagent_supervisor"))
            return call("subagent_supervisor", {
              action: "reply",
              replyTo: request[1],
              message: "PARENT_ACK",
            });
          if (!messages.includes("CHILD_WORKTREE_COMPLETE"))
            return text("WAITING_FOR_CHILD");
        }
      }
      return cwd === config.source
        ? call("EnterWorktree", { path: config.target })
        : call("ExitWorktree", { action: "keep" });
    }),
  );
}
