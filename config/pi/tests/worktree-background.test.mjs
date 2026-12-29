import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { subagentsPackage } from "./pi-host.mjs";
import { join } from "node:path";
import test from "node:test";
import { createSessionSwitcher } from "../extensions/worktree/background.js";
import { host, runtimeHarness } from "./runtime-harness.mjs";
import { fixture as worktreeFixture } from "./worktree-fixture.mjs";

const TITLE =
  "pi-subagents: switch sessions?\n\nBackground subagent work in this session:";
const RUNNING = `${TITLE}\n  1 run queued or running`;
const CHOICES = [
  "Stay here",
  "Switch and take the work",
  "Switch and leave the work here",
];
const REQUEST = "subagents:rpc:v1:request";
const FILE = "/replacement.jsonl";

function status(runs = [{ kind: "subagent", state: "running" }]) {
  return {
    details: { mode: "single" },
    asyncSnapshot: {
      kind: "pi-subagents.async-status-snapshot",
      version: 1,
      omitted: { runs: 0, children: 0, byteLimitExceeded: false },
      runs,
    },
  };
}

function fixture(data = status(), { advertised = false, respond = true } = {}) {
  const bus = new EventEmitter();
  const requests = [];
  const delegated = [];
  const original = async function (...args) {
    assert.equal(this, ui);
    delegated.push(args);
    return "manual answer";
  };
  const ui = { select: original };
  const pi = {
    events: {
      on(event, handler) {
        bus.on(event, handler);
        return () => bus.off(event, handler);
      },
      emit(event, payload) {
        bus.emit(event, payload);
      },
    },
  };
  bus.on(REQUEST, (request) => {
    requests.push(request);
    if (respond)
      queueMicrotask(() =>
        bus.emit(`subagents:rpc:v1:reply:${request.requestId}`, {
          version: 1,
          requestId: request.requestId,
          success: true,
          data,
        }),
      );
  });
  const switchSession = createSessionSwitcher(pi);
  const source = "/source.jsonl";
  if (advertised)
    bus.emit("subagents:rpc:v1:ready", { session: { sessionFile: source } });
  return {
    switchSession,
    ui,
    requests,
    delegated,
    assertRestored() {
      assert.equal(ui.select, original);
      assert.deepEqual(bus.eventNames(), [REQUEST, "subagents:rpc:v1:ready"]);
      assert.ok(
        requests.every(
          ({ version, method }) => version === 1 && method === "status",
        ),
      );
    },
    switch(perform, options, withSession) {
      return switchSession(
        {
          ui,
          switchSession: perform,
          sessionManager: { getSessionFile: () => source },
        },
        FILE,
        withSession,
        options,
      );
    },
  };
}

test("input during the status request prevents native replacement", async () => {
  const f = fixture(status(), { advertised: true });
  let input = false;
  const pending = f.switch(() => assert.fail("started replacement"), {
    cancelled: () => input,
  });
  assert.equal(f.requests.length, 1);
  input = true;
  assert.equal((await pending).cancelled, true);
  f.assertRestored();
});

test("takes native background work only for the exact select inside the worktree switch", async () => {
  const f = fixture();
  const callback = async () => {};
  const native = { cancelled: false, extra: "native result" };
  const opts = { signal: new AbortController().signal };
  const entered = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const unrelated = [
    ["Trust the destination?", CHOICES, opts],
    [RUNNING, [...CHOICES].reverse(), opts],
    [RUNNING, [...CHOICES, "Another option"], opts],
    [`${RUNNING}\nChanged body`, CHOICES, opts],
  ];
  const pending = f.switch(
    async (file, options) => {
      entered.resolve();
      await proceed.promise;
      assert.equal(file, FILE);
      assert.equal(options.withSession, callback);
      for (const args of unrelated)
        assert.equal(await f.ui.select(...args), "manual answer");
      assert.equal(await f.ui.select(RUNNING, CHOICES, opts), CHOICES[1]);
      return native;
    },
    undefined,
    callback,
  );
  await entered.promise;
  try {
    assert.equal(await f.ui.select(RUNNING, CHOICES, opts), "manual answer");
    const concurrent = await f.switch(() => assert.fail("concurrent switch"));
    assert.equal(concurrent.cancelled, true);
  } finally {
    proceed.resolve();
  }
  assert.equal(await pending, native);
  assert.equal(await f.ui.select(RUNNING, CHOICES, opts), "manual answer");
  assert.deepEqual(f.delegated, [
    [RUNNING, CHOICES, opts],
    ...unrelated,
    [RUNNING, CHOICES, opts],
  ]);
  assert.equal(f.requests.length, 1);
  f.assertRestored();
});

test("takes multiple verified native runs, including a queued run", async () => {
  const f = fixture(
    status([
      { kind: "subagent", state: "running" },
      { kind: "subagent", state: "queued" },
    ]),
  );
  const result = await f.switch(async () => ({
    cancelled:
      (await f.ui.select(`${TITLE}\n  2 runs queued or running`, CHOICES)) !==
      CHOICES[1],
  }));
  assert.deepEqual(result, { cancelled: false });
  assert.equal(f.requests.length, 1);
  f.assertRestored();
});

test("passes through native cancellation and errors, restoring the old UI even if ctx is stale", async () => {
  const f = fixture();
  const cancelled = { cancelled: true };
  assert.equal(await f.switch(async () => cancelled), cancelled);
  f.assertRestored();
  let stale = false;
  const error = new Error("switch failed");
  const ctx = {
    get ui() {
      assert.equal(stale, false);
      return f.ui;
    },
    async switchSession() {
      assert.equal(await f.ui.select(RUNNING, CHOICES), CHOICES[1]);
      stale = true;
      throw error;
    },
  };
  await assert.rejects(
    f.switchSession(ctx, FILE),
    (caught) => caught === error,
  );
  f.assertRestored();
});

test("leaves non-UI contexts untouched", async () => {
  const f = fixture();
  const result = await f.switchSession(
    {
      hasUI: false,
      get ui() {
        assert.fail("should not access the shared no-op UI");
      },
      switchSession() {
        assert.fail("should not replace a headless worktree session");
      },
    },
    FILE,
  );
  assert.equal(result.cancelled, true);
  f.assertRestored();
});

test("uses native switching unchanged when pi-subagents is not loaded", async () => {
  const f = fixture();
  const native = { cancelled: false };
  assert.equal(await f.switch(async () => native), native);
  assert.equal(f.requests.length, 0);
  f.assertRestored();
});

for (const { name, data, title = RUNNING, remove, reason, respond } of [
  {
    name: "runtime-bound work",
    data: status([{ kind: "workflow", state: "running" }]),
    reason: /workflow/,
  },
  {
    name: "detached foreground work",
    data: { details: { mode: "management" } },
    reason: /Foreground/,
  },
  {
    name: "pending-only results",
    data: status([]),
    title: `${TITLE}\n  Undelivered results`,
    reason: /results have not been delivered/,
  },
  {
    name: "nested work",
    data: status([]),
    title: `${TITLE}\n  Nested subagents still running`,
    reason: /Nested subagent work/,
  },
  {
    name: "supervisor questions",
    data: status(),
    title: `${RUNNING}\n  Questions awaiting a reply`,
    reason: /questions are still pending/,
  },
  {
    name: "worktree removal with an active run",
    data: status(),
    remove: true,
    reason: /using the worktree/,
  },
  {
    name: "inconsistent status",
    data: status([]),
    reason: /all background runs/,
  },
  {
    name: "unknown status format",
    data: { details: { mode: "single" } },
    reason: /verify pi-subagents status/,
  },
  {
    name: "status timeout",
    respond: false,
    reason: /verify pi-subagents status/,
  },
]) {
  test(`refuses automatic handoff for ${name}`, async () => {
    const f = fixture(data, { respond });
    const result = await f.switch(
      async () => {
        assert.equal(await f.ui.select(title, CHOICES), CHOICES[0]);
        return { cancelled: true };
      },
      { remove },
    );
    assert.equal(result.cancelled, true);
    assert.match(result.reason, reason);
    assert.match(result.reason, /then retry/);
    assert.equal(f.delegated.length, 0);
    assert.equal(f.requests.length, 1);
    f.assertRestored();
  });
}

test("checks for detached foreground work even when no native prompt would appear", async () => {
  const f = fixture({ details: { mode: "management" } }, { advertised: true });
  const result = await f.switch(() =>
    assert.fail("should not replace the runtime"),
  );
  assert.equal(result.cancelled, true);
  assert.match(result.reason, /Foreground/);
  assert.equal(f.requests.length, 1);
  f.assertRestored();
});

test("rechecks status when the guard opens, not just before starting the switch", async () => {
  const data = status([]);
  const f = fixture(data, { advertised: true });
  const result = await f.switch(async () => {
    data.asyncSnapshot.runs.push({ kind: "workflow", state: "queued" });
    assert.equal(await f.ui.select(RUNNING, CHOICES), CHOICES[0]);
    return { cancelled: true };
  });
  assert.match(result.reason, /workflow/);
  assert.equal(f.requests.length, 2);
  f.assertRestored();
});

const subagents = subagentsPackage(host);

test(
  "real Pi and the installed pi-subagents guard hand off a live native run",
  {
    skip: !subagents && "Requires Pi and pi-subagents",
    timeout: 30_000,
  },
  async (t) => {
    const cleanups = [];
    const sandbox = { after: (cleanup) => cleanups.unshift(cleanup) };
    t.after(async () => {
      for (const cleanup of cleanups) await cleanup();
    });
    const f = worktreeFixture(sandbox);
    const inherited = Object.keys(process.env).filter((name) =>
      name.startsWith("PI_"),
    );
    const saved = Object.fromEntries(
      inherited.map((name) => [name, process.env[name]]),
    );
    for (const name of inherited) delete process.env[name];
    process.env.PI_CODING_AGENT_DIR = join(f.dir, "profile");
    process.env.PI_SUBAGENTS_TEMP_ROOT = join(f.dir, "subagent-runs");
    sandbox.after(() => {
      delete process.env.PI_CODING_AGENT_DIR;
      delete process.env.PI_SUBAGENTS_TEMP_ROOT;
      Object.assign(process.env, saved);
    });
    const manager = host.SessionManager.create(
      f.source,
      join(f.dir, "sessions"),
    );
    const target = host.SessionManager.create(
      f.target,
      manager.getSessionDir(),
    );
    mkdirSync(manager.getSessionDir(), { recursive: true });
    for (const session of [manager, target])
      writeFileSync(
        session.getSessionFile(),
        `${JSON.stringify(session.getHeader())}\n`,
      );
    const runRoot = join(
      process.env.PI_SUBAGENTS_TEMP_ROOT,
      "async-subagent-runs",
    );
    const runId = "worktree-background-fixture";
    const runDir = join(runRoot, runId);
    mkdirSync(runDir, { recursive: true });
    mkdirSync(join(runRoot, ".active-runs"));
    writeFileSync(join(runRoot, ".active-runs", runId), "");
    writeFileSync(
      join(runDir, "status.json"),
      JSON.stringify({
        runId,
        pid: process.pid,
        sessionId: manager.getSessionFile(),
        cwd: f.source,
        mode: "single",
        state: "running",
        startedAt: Date.now(),
        lastUpdate: Date.now(),
        steps: [{ agent: "worker", status: "running" }],
      }),
    );

    const visible = [];
    const requests = [];
    const results = [];
    const h = await runtimeHarness(sandbox, f, {
      manager,
      resources: { additionalExtensionPaths: [subagents.entry] },
      extension(pi) {
        const switchSession = createSessionSwitcher(pi);
        pi.events.on(REQUEST, (request) => requests.push(request.method));
        pi.registerCommand("test-background-switch", {
          async handler(mode, ctx) {
            const file = (
              ctx.cwd === f.source ? target : manager
            ).getSessionFile();
            const ui = ctx.ui;
            const select = ui.select;
            const record = async (title, options) => {
              visible.push([title, options]);
              return CHOICES[0];
            };
            ui.select = record;
            try {
              results.push(
                mode === "auto"
                  ? await switchSession(ctx, file)
                  : await ctx.switchSession(file),
              );
              assert.equal(ui.select, record);
            } finally {
              ui.select = select;
            }
          },
        });
      },
    });
    await h.runtime.session.prompt("/test-background-switch manual");
    assert.deepEqual(results, [{ cancelled: true }]);
    assert.deepEqual(visible, [[RUNNING, CHOICES]]);
    await h.runtime.session.prompt("/test-background-switch auto");
    assert.deepEqual(results.at(-1), { cancelled: false });
    assert.equal(h.runtime.cwd, f.target);
    assert.deepEqual(visible, [[RUNNING, CHOICES]]);
    await h.runtime.session.prompt("/test-background-switch manual");
    assert.deepEqual(results.at(-1), { cancelled: true });
    assert.deepEqual(visible, [
      [RUNNING, CHOICES],
      [RUNNING, CHOICES],
    ]);
    assert.deepEqual(requests, ["status", "status"]);
    assert.deepEqual(h.errors, []);
  },
);
