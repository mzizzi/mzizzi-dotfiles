import assert from "node:assert/strict";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerCron } from "../extensions/cron/jobs.js";
import { call, hostTest, runtimeHarness } from "./runtime-harness.mjs";
import { fixture } from "./worktree-fixture.mjs";

const CRON_TOOLS = ["CronCreate", "CronList", "CronDelete"];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Longer than the extension's one-second recheck delay.
const QUIET_MS = 1_500;

// Fake schedule: the cron text is the delay in milliseconds.
const afterMs = (cron, after) => after + Number(cron);

const textOf = (message) =>
  typeof message.content === "string"
    ? message.content
    : message.content.map((part) => part.text ?? `<${part.type}>`).join("");
const transcript = (h) =>
  h.runtime.session.messages
    .filter((message) => ["user", "assistant"].includes(message.role))
    .map((message) => `${message.role}: ${textOf(message)}`);
const lastResult = (h) =>
  textOf(
    h.runtime.session.messages.findLast(
      (message) => message.role === "toolResult",
    ),
  );
async function listed(h) {
  await h.prompt([call("CronList")]);
  return lastResult(h);
}
async function waitForPrompt(h, prompt) {
  const deadline = Date.now() + 10_000;
  while (!transcript(h).includes(`user: ${prompt}`)) {
    assert.ok(Date.now() < deadline, transcript(h).join("\n"));
    await sleep(20);
  }
  await h.runtime.session.waitForIdle();
}

const cronHarness = (t, f, options = {}) =>
  runtimeHarness(t, f, {
    ...options,
    tools: [...CRON_TOOLS, "hold"],
    extension(pi) {
      registerCron(pi, afterMs);
      pi.registerTool({
        name: "hold",
        label: "hold",
        description: "Keep the turn running",
        parameters: { type: "object", properties: {} },
        async execute() {
          await sleep(600);
          return { content: [{ type: "text", text: "held" }], details: {} };
        },
      });
    },
  });
const create = (cron, prompt) =>
  call("CronCreate", { cron, prompt, recurring: false });

hostTest("a scheduled prompt starts a turn in the idle session", async (t) => {
  const output = ["log", "info", "warn", "error"].map((name) =>
    t.mock.method(console, name),
  );
  const h = await cronHarness(t, fixture(t));
  await h.prompt([create("500", "scheduled check")]);
  assert.equal(h.runtime.session.isIdle, true);
  assert.equal(transcript(h).includes("user: scheduled check"), false);
  await waitForPrompt(h, "scheduled check");
  assert.deepEqual(transcript(h).slice(-2), [
    "user: scheduled check",
    "assistant: fixture complete",
  ]);
  assert.equal(await listed(h), "No cron jobs.");
  assert.deepEqual(h.errors, []);
  for (const method of output) assert.equal(method.mock.callCount(), 0);
});

hostTest("a prompt that comes due mid-turn runs after the turn", async (t) => {
  const h = await cronHarness(t, fixture(t));
  h.responses.push([create("200", "scheduled check")], [call("hold")]);
  await h.runtime.session.prompt("user work");
  await waitForPrompt(h, "scheduled check");
  assert.deepEqual(transcript(h), [
    "user: user work",
    "assistant: <toolCall>",
    "assistant: <toolCall>",
    "assistant: fixture complete",
    "user: scheduled check",
    "assistant: fixture complete",
  ]);
  assert.deepEqual(h.errors, []);
});

hostTest("jobs survive reload and resume but not new or forked sessions", async (t) => {
  const h = await cronHarness(t, fixture(t));
  await h.prompt([create("60000", "later check")]);
  await h.prompt([create("1500", "scheduled check")]);
  const source = h.runtime.session.sessionFile;

  await h.runtime.session.reload();
  await waitForPrompt(h, "scheduled check");
  assert.match(await listed(h), /later check/);

  await h.runtime.fork(h.runtime.session.sessionManager.getLeafId(), {
    position: "at",
  });
  assert.notEqual(h.runtime.session.sessionFile, source);
  assert.equal(await listed(h), "No cron jobs.");

  await h.runtime.newSession();
  assert.equal(await listed(h), "No cron jobs.");

  await h.runtime.switchSession(source);
  assert.match(await listed(h), /later check/);
  assert.deepEqual(h.errors, []);
});

hostTest("a worktree switch completes while a job waits and leaves the job behind", async (t) => {
  const f = fixture(t);
  const h = await cronHarness(t, f);
  h.onConfirm(async () => {
    await sleep(400);
    return true;
  });
  h.responses.push([create("200", "scheduled check")]);
  await h.prompt([call("EnterWorktree", { path: f.target })]);
  assert.equal(h.runtime.cwd, f.target);
  await sleep(QUIET_MS);
  assert.equal(await listed(h), "No cron jobs.");
  assert.equal(transcript(h).includes("user: scheduled check"), false);
  assert.deepEqual(h.errors, []);
});

const croner = new URL("../../../node_modules/croner", import.meta.url);
hostTest("Pi loads the linked extension with croner from the repo root", async (t) => {
  if (!existsSync(croner)) return t.skip("Install the root dependencies for croner");
  const f = fixture(t);
  const extensions = join(f.dir, "agent/extensions");
  mkdirSync(extensions, { recursive: true });
  symlinkSync(
    fileURLToPath(new URL("../extensions/cron", import.meta.url)),
    join(extensions, "cron"),
  );
  const h = await runtimeHarness(t, f, {
    tools: CRON_TOOLS,
    resources: { noExtensions: false, extensionFactories: [] },
  });
  await h.prompt([call("CronCreate", { cron: "0 * * * *", prompt: "hourly" })]);
  assert.match(lastResult(h), /^Created recurring job \w+\. Next run: .* \d\d:00:00 /);
  await h.prompt([call("CronCreate", { cron: "* * * * * *", prompt: "x" })]);
  assert.match(lastResult(h), /use 5 fields/);
  assert.deepEqual(h.errors, []);
});
