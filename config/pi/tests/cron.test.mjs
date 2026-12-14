import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { registerCron, STATE_TYPE } from "../extensions/cron/jobs.js";

const MINUTE = 60_000;
// After a due time, enough for the recheck delay that follows a settled turn or input.
const RECHECK = 1_000;

// Fake schedule: the cron text is a number of minutes between runs.
function everyMinutes(cron, after) {
  const step = Number(cron) * MINUTE;
  if (!step) throw new Error(`Invalid cron expression "${cron}"`);
  return (Math.floor(after / step) + 1) * step;
}

const clock = (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  return t.mock.timers;
};

function harness({
  entries = [],
  reason = "startup",
  sessionId = "session-a",
  hasUI = true,
} = {}) {
  const handlers = new Map();
  const tools = new Map();
  const sent = [];
  const notices = [];
  const state = { idle: true, failSave: false };
  const ctx = {
    hasUI,
    isIdle: () => state.idle,
    sessionManager: { getEntries: () => entries, getSessionId: () => sessionId },
    ui: { notify: (text) => notices.push(text) },
  };
  registerCron(
    {
      on: (name, handler) => handlers.set(name, handler),
      registerTool: (tool) => tools.set(tool.name, tool),
      appendEntry: (customType, data) => {
        if (state.failSave) throw new Error("disk full");
        entries.push({ type: "custom", customType, data });
      },
      sendUserMessage: (text) => sent.push(text),
    },
    everyMinutes,
  );
  const event = (name, value = {}) => handlers.get(name)(value, ctx);
  const call = async (name, params = {}) =>
    (await tools.get(name).execute("test", params, undefined, undefined, ctx))
      .content[0].text;
  event("session_start", { reason });
  return {
    entries,
    event,
    call,
    sent,
    notices,
    state,
    tools,
    async create(cron, prompt, recurring) {
      const text = await call("CronCreate", { cron, prompt, recurring });
      return text.match(/job ([0-9a-f]{8})\./)[1];
    },
    list: async () => {
      const text = await call("CronList");
      return text === "No cron jobs." ? [] : JSON.parse(text);
    },
    settle() {
      state.idle = true;
      event("agent_settled");
    },
  };
}

test("a recurring job runs on each match and reports its actual next run", async (t) => {
  const timers = clock(t);
  const h = harness();
  assert.match(
    await h.call("CronCreate", { cron: "5", prompt: "check" }),
    new RegExp(
      `^Created recurring job [0-9a-f]{8}\\. Next run: ${RegExp.escape(String(new Date(5 * MINUTE)))}\\.$`,
    ),
  );
  timers.tick(5 * MINUTE - 1);
  assert.deepEqual(h.sent, []);
  timers.tick(1);
  assert.deepEqual(h.sent, ["check"]);
  timers.tick(5 * MINUTE);
  assert.deepEqual(h.sent, ["check", "check"]);
  const [job] = await h.list();
  assert.equal(job.recurring, true);
  assert.equal(job.nextRun, String(new Date(15 * MINUTE)));
});

test("a one-shot job runs once and is deleted", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "once", false);
  timers.tick(5 * MINUTE);
  assert.deepEqual(h.sent, ["once"]);
  assert.deepEqual(await h.list(), []);
  timers.tick(20 * MINUTE);
  assert.deepEqual(h.sent, ["once"]);
});

test("an invalid schedule or a full job list creates nothing", async (t) => {
  clock(t);
  const h = harness();
  await assert.rejects(h.create("bad", "x"), /Invalid cron expression/);
  assert.equal(h.entries.length, 0);
  for (let i = 0; i < 50; i++) await h.create("5", "x");
  await assert.rejects(h.create("5", "x"), /Job limit reached \(50\)/);
});

test("a deleted job does not run, even while its prompt waits", async (t) => {
  const timers = clock(t);
  const h = harness();
  const waiting = await h.create("5", "waiting");
  const future = await h.create("10", "future");
  h.state.idle = false;
  timers.tick(6 * MINUTE);
  await h.call("CronDelete", { id: waiting });
  await h.call("CronDelete", { id: future });
  await assert.rejects(h.call("CronDelete", { id: future }), /not found/);
  h.settle();
  timers.tick(20 * MINUTE);
  assert.deepEqual(h.sent, []);
});

test("a busy session holds one prompt and skips runs that come due while it waits", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "check");
  h.state.idle = false;
  timers.tick(17 * MINUTE);
  assert.deepEqual(h.sent, []);
  assert.match((await h.list())[0].nextRun, /waiting/);
  h.settle();
  assert.deepEqual(h.sent, []);
  timers.tick(RECHECK);
  assert.deepEqual(h.sent, ["check"]);
  timers.tick(2 * MINUTE);
  assert.deepEqual(h.sent, ["check"]);
  timers.tick(MINUTE);
  assert.deepEqual(h.sent, ["check", "check"]);
});

test("a prompt that waits for compaction runs without a settled event", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "check");
  h.state.idle = false;
  timers.tick(5 * MINUTE);
  h.state.idle = true;
  timers.tick(RECHECK);
  assert.deepEqual(h.sent, ["check"]);
});

test("jobs due together run one turn at a time, longest wait first", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("10", "second");
  await h.create("5", "first");
  h.state.idle = false;
  timers.tick(10 * MINUTE);
  h.settle();
  timers.tick(RECHECK);
  assert.deepEqual(h.sent, ["first"]);
  h.state.idle = false;
  timers.tick(MINUTE);
  assert.deepEqual(h.sent, ["first"]);
  h.settle();
  timers.tick(RECHECK);
  assert.deepEqual(h.sent, ["first", "second"]);
});

test("user input at the due time goes first", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "check");
  timers.tick(5 * MINUTE - 1);
  h.event("input");
  timers.tick(1);
  h.state.idle = false;
  timers.tick(RECHECK);
  assert.deepEqual(h.sent, []);
});

test("shutdown clears the timer", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "check");
  h.event("session_shutdown");
  h.event("agent_settled");
  timers.tick(20 * MINUTE);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.notices, []);
});

test("reload and resume restore jobs; new, forked and headless sessions run none", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "check");
  h.event("session_shutdown");
  const restore = (options) =>
    harness({ entries: structuredClone(h.entries), ...options });
  const open = ["reload", "resume", "startup"].map((reason) =>
    restore({ reason }),
  );
  const forked = restore({ reason: "fork", sessionId: "session-b" });
  const fresh = harness({ reason: "new", sessionId: "session-c" });
  const headless = restore({ hasUI: false });
  assert.deepEqual(await forked.list(), []);
  assert.deepEqual(await fresh.list(), []);
  await assert.rejects(headless.create("5", "x"), /stays open/);
  timers.tick(5 * MINUTE);
  for (const session of open) assert.deepEqual(session.sent, ["check"]);
  for (const session of [forked, fresh, headless])
    assert.deepEqual(session.sent, []);
});

test("a fork saves its own jobs without changing the source session's", async (t) => {
  clock(t);
  const h = harness();
  await h.create("5", "source");
  const fork = harness({ entries: h.entries, reason: "fork", sessionId: "b" });
  await fork.create("5", "fork");
  const prompts = async (sessionId) =>
    (await harness({ entries: h.entries, sessionId }).list()).map(
      (job) => job.prompt,
    );
  assert.deepEqual(await prompts("session-a"), ["source"]);
  assert.deepEqual(await prompts("b"), ["fork"]);
});

test("runs missed while Pi was closed are skipped, and a missed one-shot is reported and deleted", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "recurring");
  await h.create("5", "one-shot", false);
  await h.create("60", "later one-shot", false);
  h.event("session_shutdown");
  timers.tick(17 * MINUTE);
  const resumed = harness({ entries: h.entries, reason: "resume" });
  assert.equal(resumed.notices.length, 1);
  assert.match(resumed.notices[0], /did not run and is deleted.*"one-shot"/);
  timers.tick(2 * MINUTE);
  assert.deepEqual(resumed.sent, []);
  assert.deepEqual(
    (await resumed.list()).map((job) => job.prompt),
    ["recurring", "later one-shot"],
  );
  timers.tick(MINUTE);
  assert.deepEqual(resumed.sent, ["recurring"]);
  assert.deepEqual(harness({ entries: h.entries }).notices, []);
});

test("a run that comes due during reload runs after it", async (t) => {
  const timers = clock(t);
  const h = harness();
  await h.create("5", "one-shot", false);
  timers.tick(5 * MINUTE - 1);
  h.event("session_shutdown");
  timers.tick(1);
  const reloaded = harness({ entries: h.entries, reason: "reload" });
  timers.tick(RECHECK);
  assert.deepEqual(reloaded.sent, ["one-shot"]);
});

test("a failed save keeps the job list and does not throw from the timer", async (t) => {
  const timers = clock(t);
  const h = harness();
  const id = await h.create("5", "check");
  h.state.failSave = true;
  await assert.rejects(h.create("5", "lost"), /disk full/);
  await assert.rejects(h.call("CronDelete", { id }), /disk full/);
  assert.equal((await h.list()).length, 1);
  timers.tick(5 * MINUTE + RECHECK);
  assert.deepEqual(h.notices, ["Cron job failed: disk full"]);
  h.state.failSave = false;
  timers.tick(5 * MINUTE);
  assert.deepEqual(h.sent, ["check"]);
});

test("after the computer sleeps, missed runs produce one prompt", async (t) => {
  // Separate clocks: the date moves during sleep; timers do not.
  let now = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(Date, "now", () => now);
  const h = harness();
  await h.create("60", "check");
  now = 200 * MINUTE;
  t.mock.timers.tick(MINUTE);
  assert.deepEqual(h.sent, ["check"]);
  t.mock.timers.tick(5 * MINUTE);
  assert.deepEqual(h.sent, ["check"]);
});

test("subagent processes register nothing", (t) => {
  const previous = process.env.PI_SUBAGENT_CHILD;
  process.env.PI_SUBAGENT_CHILD = "1";
  t.after(() => {
    if (previous === undefined) delete process.env.PI_SUBAGENT_CHILD;
    else process.env.PI_SUBAGENT_CHILD = previous;
  });
  registerCron(
    {
      on: () => assert.fail("child registered a handler"),
      registerTool: () => assert.fail("child registered a tool"),
    },
    everyMinutes,
  );
});

test("a scheduled job does not keep the process alive", () => {
  const script = `
    import { registerCron } from ${JSON.stringify(new URL("../extensions/cron/jobs.js", import.meta.url))};
    const jobs = [{ id: "a", cron: "x", prompt: "x", recurring: true, nextRun: Date.now() + 3_600_000 }];
    registerCron({
      registerTool() {},
      on: (name, handler) => name === "session_start" && handler({ reason: "resume" }, {
        hasUI: true,
        sessionManager: {
          getSessionId: () => "s",
          getEntries: () => [{ type: "custom", customType: ${JSON.stringify(STATE_TYPE)}, data: { sessionId: "s", jobs } }],
        },
      }),
    });`;
  execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    timeout: 10_000,
    stdio: "pipe",
  });
});
