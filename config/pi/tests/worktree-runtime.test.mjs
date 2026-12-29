import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  prepareReplacement,
  restoreState,
  STATE_TYPE,
} from "../extensions/worktree/transition.js";
import { inspectCheckout } from "../extensions/worktree/git-worktree.js";
import { fixture as worktreeFixture } from "./worktree-fixture.mjs";
import { call, host, hostTest, runtimeHarness } from "./runtime-harness.mjs";

function fixture(t) {
  const f = worktreeFixture(t);
  // SessionManager can fall back to the profile even with a custom session directory.
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(f.dir, "default-agent");
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  return f;
}

hostTest(
  "installed AgentSession rejects mixed batches before all tool bodies, including malformed siblings",
  async (t) => {
    const f = fixture(t);
    const h = await runtimeHarness(t, f);
    for (const calls of [
      [call("EnterWorktree", { path: f.target }), call("probe")],
      [call("probe"), call("EnterWorktree", { path: f.target })],
      [
        call("EnterWorktree", { path: f.target }),
        call("ExitWorktree", { action: "keep" }),
      ],
      [call("unknown"), call("EnterWorktree", { path: f.target })],
      [call("read", {}), call("EnterWorktree", { path: f.target })],
    ]) {
      await h.prompt(calls);
      assert.equal(h.runtime.cwd, f.source);
      assert.equal(h.seen.length, 0);
      assert.equal(restoreState(h.runtime.session.sessionManager), null);
    }
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "real replacement enters dirty/detached paths, reloads context, retains tasks/history, hops and exits to a source subdirectory",
  async (t) => {
    const f = fixture(t);
    writeFileSync(join(f.target, "same.txt"), "target\n");
    writeFileSync(join(f.review, "same.txt"), "review\n");
    writeFileSync(join(f.source, "source-only.txt"), "preserve\n");
    writeFileSync(join(f.source, "AGENTS.md"), "SOURCE_RESOURCE_MARKER\n");
    writeFileSync(join(f.target, "AGENTS.md"), "DESTINATION_RESOURCE_MARKER\n");
    const source = join(f.source, "subdir");
    const h = await runtimeHarness(t, f, { cwd: source });
    await h.prompt([
      call("TaskCreate", {
        subject: "Preserved phase",
        description: "Fixture phase",
      }),
    ]);
    const first = h.runtime.session.sessionFile;
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.equal(
      h.runtime.cwd,
      f.target,
      JSON.stringify({
        messages: h.runtime.session.messages,
        errors: h.errors,
        notices: h.notices,
      }),
    );
    assert.notEqual(h.runtime.session.sessionFile, first);
    assert.match(h.runtime.session.systemPrompt, /DESTINATION_RESOURCE_MARKER/);
    assert.doesNotMatch(
      h.runtime.session.systemPrompt,
      /SOURCE_RESOURCE_MARKER/,
    );
    assert.equal(
      restoreState(h.runtime.session.sessionManager).originalCwd,
      source,
    );
    assert.ok(
      h.runtime.session.sessionManager
        .getBranch()
        .some(
          (entry) =>
            entry.type === "custom" && entry.customType === "mzizzi-tasks-v1",
        ),
    );
    await h.prompt([call("probe")]);
    assert.deepEqual(h.seen.at(-1), { cwd: f.target, content: "target\n" });
    await h.prompt([
      call("write", { path: "written.txt", content: "destination only\n" }),
    ]);
    assert.equal(existsSync(join(f.source, "written.txt")), false);
    assert.equal(
      readFileSync(join(f.target, "written.txt"), "utf8"),
      "destination only\n",
    );
    await h.prompt([
      call("read", { path: "same.txt" }),
      call("bash", { command: "pwd" }),
      call("grep", { pattern: "target", path: "same.txt" }),
    ]);
    const results = h.runtime.session.messages.filter(
      (message) => message.role === "toolResult",
    );
    assert.ok(
      results.some(
        (message) =>
          message.toolName === "read" &&
          message.content[0].text.includes("target"),
      ),
    );
    assert.ok(
      results.some(
        (message) =>
          message.toolName === "bash" &&
          message.content[0].text.includes(f.target),
      ),
    );
    assert.ok(
      results.some(
        (message) =>
          message.toolName === "grep" &&
          message.content[0].text.includes("target"),
      ),
    );
    await h.prompt([call("EnterWorktree", { path: f.review })]);
    assert.equal(
      restoreState(h.runtime.session.sessionManager).current.detached,
      true,
    );
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.equal(
      restoreState(h.runtime.session.sessionManager).originalCwd,
      source,
    );
    await h.prompt([call("ExitWorktree", { action: "keep" })]);
    assert.equal(h.runtime.cwd, source);
    assert.equal(
      restoreState(h.runtime.session.sessionManager).originalCwd,
      null,
    );
    assert.ok(
      h.runtime.session.messages.some(
        (message) => message.toolName === "probe",
      ),
    );
    assert.equal(
      readFileSync(join(f.source, "source-only.txt"), "utf8"),
      "preserve\n",
    );
    assert.ok(existsSync(f.target) && existsSync(f.review));
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "user-level extension links, package skills and resources survive entry and return",
  async (t) => {
    const f = fixture(t);
    const packagePath = join(f.dir, "user package");
    const skillPath = join(packagePath, "skills/worktree-package-probe");
    mkdirSync(skillPath, { recursive: true });
    writeFileSync(
      join(packagePath, "package.json"),
      JSON.stringify({
        name: "worktree-package-probe",
        pi: { skills: ["./skills"] },
      }),
    );
    writeFileSync(
      join(skillPath, "SKILL.md"),
      "---\nname: worktree-package-probe\ndescription: Check package continuity.\n---\nWORKTREE_PACKAGE_SKILL_MARKER\n",
    );
    writeFileSync(join(skillPath, "resource.txt"), "STABLE_PACKAGE_RESOURCE\n");
    const extensions = join(f.dir, "agent/extensions");
    mkdirSync(extensions, { recursive: true });
    for (const name of ["worktree", "tasks"]) {
      symlinkSync(
        resolve(`config/pi/extensions/${name}`),
        join(extensions, name),
      );
    }
    const requests = [];
    const h = await runtimeHarness(t, f, {
      packages: [packagePath],
      resources: { noExtensions: false, extensionFactories: [] },
      onRequest: (context) =>
        requests.push(
          JSON.stringify(
            context.messages.findLast((message) => message.role === "user")
              ?.content,
          ),
        ),
    });
    await h.prompt(
      [call("EnterWorktree", { path: f.target })],
      "/skill:worktree-package-probe before-entry",
    );
    assert.equal(h.runtime.cwd, f.target);
    assert.ok(
      requests.some(
        (request) =>
          request.includes("WORKTREE_PACKAGE_SKILL_MARKER") &&
          request.includes("before-entry"),
      ),
    );
    assert.ok(h.runtime.session.systemPrompt.includes(skillPath));
    await h.prompt(
      [call("read", { path: join(skillPath, "resource.txt") })],
      "/skill:worktree-package-probe after-entry",
    );
    assert.ok(requests.at(-1).includes("WORKTREE_PACKAGE_SKILL_MARKER"));
    assert.ok(requests.at(-1).includes("after-entry"));
    for (const name of ["EnterWorktree", "ExitWorktree", "TaskList"]) {
      assert.ok(h.runtime.session.getActiveToolNames().includes(name));
    }
    assert.ok(
      h.runtime.session.messages.some(
        (message) =>
          message.role === "toolResult" &&
          message.toolName === "read" &&
          message.content.some((part) =>
            part.text?.includes("STABLE_PACKAGE_RESOURCE"),
          ),
      ),
    );
    await h.prompt([call("ExitWorktree", { action: "keep" })]);
    assert.equal(h.runtime.cwd, f.source);
    await h.prompt([], "/skill:worktree-package-probe after-return");
    assert.ok(requests.at(-1).includes("WORKTREE_PACKAGE_SKILL_MARKER"));
    assert.ok(requests.at(-1).includes("after-return"));
    for (const name of ["EnterWorktree", "ExitWorktree", "TaskList"]) {
      assert.ok(h.runtime.session.getActiveToolNames().includes(name));
    }
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "cwd-bound MCP reconnects after entry, a dropped connection, and return",
  async (t) => {
    const f = fixture(t);
    writeFileSync(join(f.target, "same.txt"), "target MCP context\n");
    const logPath = join(f.dir, "mcp-lifecycle.jsonl");
    const h = await runtimeHarness(t, f, {
      tools: ["mcp__cwd_probe__probe"],
      mcp: {
        name: "cwd-probe",
        source: join(f.dir, "mcp.json"),
        scope: "user",
        config: {
          command: process.execPath,
          args: [
            fileURLToPath(new URL("./fixtures/cwd-mcp.mjs", import.meta.url)),
            logPath,
          ],
          exposure: "direct",
        },
      },
    });
    const probe = async () => {
      await h.prompt([call("mcp__cwd_probe__probe")]);
      const message = h.runtime.session.messages.findLast(
        (message) =>
          message.role === "toolResult" &&
          message.toolName === "mcp__cwd_probe__probe",
      );
      assert.equal(
        message.isError,
        false,
        JSON.stringify({
          message,
          notices: h.notices,
          errors: h.errors,
          tools: h.runtime.session.getAllTools().map((tool) => tool.name),
        }),
      );
      return JSON.parse(message.content[0].text);
    };
    const source = await probe();
    assert.equal(source.cwd, f.source);
    assert.equal(source.text, "source\n");
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    const destination = await probe();
    assert.equal(destination.cwd, f.target);
    assert.equal(destination.text, "target MCP context\n");
    assert.notEqual(destination.pid, source.pid);

    process.kill(destination.pid, "SIGTERM");
    // Let the real MCP transport observe process exit, rather than racing its next call.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const reconnected = await probe();
    assert.equal(reconnected.cwd, f.target);
    assert.notEqual(reconnected.pid, destination.pid);

    await h.prompt([call("ExitWorktree", { action: "keep" })]);
    const returned = await probe();
    assert.equal(returned.cwd, f.source);
    assert.equal(returned.text, "source\n");
    assert.notEqual(returned.pid, reconnected.pid);
    const lifecycle = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map(JSON.parse);
    for (const pid of [source.pid, destination.pid, reconnected.pid])
      assert.ok(
        lifecycle.some((entry) => entry.event === "stop" && entry.pid === pid),
      );
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "a veto leaves the source usable without a success continuation; stale commands do not switch",
  async (t) => {
    const f = fixture(t);
    const h = await runtimeHarness(t, f);
    await h.prompt([call("probe")]);
    const dir = h.runtime.session.sessionManager.getSessionDir();
    const previous = host.SessionManager.forkFrom(
      h.runtime.session.sessionFile,
      f.target,
      dir,
    );
    h.cancelSwitch();
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.deepEqual(
      (await host.SessionManager.list(f.target, dir)).map(
        (session) => session.path,
      ),
      [previous.getSessionFile()],
    );
    assert.equal(h.runtime.cwd, f.source);
    assert.equal(restoreState(h.runtime.session.sessionManager), null);
    assert.ok(
      h.runtime.session.messages.some(
        (m) => m.customType === "mzizzi-worktree-failed",
      ),
    );
    assert.equal(
      h.runtime.session.messages.some(
        (message) => message.customType === "mzizzi-worktree-completed",
      ),
      false,
    );
    await h.runtime.session.prompt("/mzizzi-worktree-transition stale");
    assert.equal(h.runtime.cwd, f.source);
    await h.prompt([call("probe")]);
    assert.equal(h.seen.at(-1).cwd, f.source);
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "the turn that receives steering can switch without a dialog",
  async (t) => {
    const f = fixture(t);
    const steering = "Use the feature checkout.";
    const requests = [];
    const h = await runtimeHarness(t, f, {
      onRequest: ({ messages }) => requests.push(messages),
      extension: (pi) => {
        pi.on("turn_end", async (_event, ctx) => {
          if (ctx.cwd === f.source && requests.length === 1)
            await h.runtime.session.prompt(steering, {
              streamingBehavior: "steer",
            });
        });
      },
    });
    h.responses.push([call("probe")]);
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.ok(
      requests[1].some(
        (message) =>
          message.role === "user" && message.content[0].text === steering,
      ),
    );
    assert.deepEqual(h.prompts, []);
    assert.equal(h.runtime.cwd, f.target);
    assert.equal(
      restoreState(h.runtime.session.sessionManager).status,
      "active",
    );
    assert.ok(
      h.runtime.session.messages.some(
        (message) => message.customType === "mzizzi-worktree-completed",
      ),
    );
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "input arriving after the model request blocks the switch even if the queue is cleared",
  async (t) => {
    const f = fixture(t);
    let cleared;
    const h = await runtimeHarness(t, f, {
      extension: (pi) => {
        pi.on("message_end", async ({ message }) => {
          if (message.role !== "assistant" || cleared) return;
          await h.runtime.session.prompt("wait", {
            streamingBehavior: "steer",
          });
          cleared = h.runtime.session.clearQueue();
        });
      },
    });
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.deepEqual(cleared.steering, ["wait"]);
    assert.equal(h.runtime.cwd, f.source);
    assert.equal(restoreState(h.runtime.session.sessionManager), null);
    assert.match(
      h.runtime.session.messages.find(
        (message) => message.role === "toolResult",
      ).content[0].text,
      /Queued or new input/,
    );
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "named entry, reuse, return by path, and clean removal need no dialog",
  async (t) => {
    const f = fixture(t);
    const h = await runtimeHarness(t, f);
    const named = join(f.source, ".claude/worktrees/feature");
    await h.prompt([call("EnterWorktree", { name: "feature" })]);
    assert.equal(h.runtime.cwd, named);
    await h.prompt([call("EnterWorktree", { path: f.source })]);
    assert.equal(h.runtime.cwd, f.source);
    assert.equal(
      restoreState(h.runtime.session.sessionManager).originalCwd,
      null,
    );
    await h.prompt([call("EnterWorktree", { name: "feature" })]);
    await h.prompt([call("ExitWorktree", { action: "remove" })]);
    assert.equal(h.runtime.cwd, f.source);
    assert.equal(existsSync(named), false);
    assert.deepEqual(h.prompts, []);
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "a fork runs tools in its own checkout, while the original can still exit",
  async (t) => {
    const f = fixture(t);
    const h = await runtimeHarness(t, f);
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    const original = h.runtime.session.sessionFile;
    const fork = host.SessionManager.forkFrom(
      original,
      f.source,
      join(f.dir, "sessions"),
    );
    await h.runtime.switchSession(fork.getSessionFile());
    await h.prompt([call("probe")]);
    assert.equal(h.seen.at(-1).cwd, f.source);
    await h.prompt([call("ExitWorktree", { action: "keep" })]);
    assert.equal(h.runtime.cwd, f.source);
    assert.ok(
      h.runtime.session.messages.some(
        (m) => m.toolName === "ExitWorktree" && m.isError,
      ),
    );
    await h.runtime.switchSession(original);
    await h.prompt([call("ExitWorktree", { action: "keep" })]);
    assert.equal(h.runtime.cwd, f.source);
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "host construction failure leaves a resumable source and never claims success",
  async (t) => {
    const f = fixture(t);
    const h = await runtimeHarness(t, f);
    const source = h.runtime.session.sessionFile;
    h.failReplacement();
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.ok(
      h.errors.some((error) =>
        /fixture replacement construction failure/.test(error.error),
      ),
    );
    const resumed = await runtimeHarness(t, f, {
      manager: host.SessionManager.open(source),
    });
    await resumed.prompt([call("probe")]);
    assert.equal(resumed.seen.at(-1).cwd, f.source);
    assert.ok(
      !resumed.runtime.session.messages.some(
        (m) => m.customType === "mzizzi-worktree-completed",
      ),
    );
  },
);

hostTest(
  "public SessionManager fork preserves selected branch, custom directory, compaction and task state",
  async (t) => {
    const f = fixture(t);
    const { SessionManager } = host;
    const source = SessionManager.create(
      f.source,
      join(f.dir, "custom-session-dir"),
    );
    const start = source.appendMessage({
      role: "user",
      content: "plan scope",
      timestamp: Date.now(),
    });
    source.appendCustomEntry("mzizzi-tasks-v1", {
      tasks: [{ id: "1", subject: "phase", status: "pending" }],
      nextId: 2,
    });
    source.appendCompaction("preserve plan scope and workflow", start, 100);
    const selected = source.getLeafId();
    source.appendMessage({
      role: "user",
      content: "abandoned branch",
      timestamp: Date.now(),
    });
    source.branch(selected);
    const current = await inspectCheckout(f.source);
    const intent = {
      id: "fixture-id",
      operation: "enter",
      originalCwd: f.source,
      origin: current,
      target: await inspectCheckout(f.target),
      destinationCwd: f.target,
    };
    const next = prepareReplacement(SessionManager, source, intent);
    assert.equal(dirname(next.file), source.getSessionDir());
    const reopened = SessionManager.open(next.file);
    assert.equal(reopened.getCwd(), f.target);
    assert.ok(
      reopened.getBranch().some((entry) => entry.type === "compaction"),
    );
    assert.ok(
      reopened
        .getBranch()
        .some((entry) => entry.customType === "mzizzi-tasks-v1"),
    );
    assert.equal(
      reopened
        .getBranch()
        .some((entry) => entry.message?.content === "abandoned branch"),
      false,
    );
    assert.equal(restoreState(reopened).id, "fixture-id");
    assert.equal(
      resolve(reopened.getHeader().parentSession),
      source.getSessionFile(),
    );
  },
);

for (const inputSource of ["interactive", "extension"]) {
  hostTest(
    `input accepted during settlement stays in the source (${inputSource})`,
    async (t) => {
      const f = fixture(t);
      let h;
      let injected = false;
      h = await runtimeHarness(t, f, {
        extension: (pi) => {
          pi.on("agent_settled", async () => {
            if (injected) return;
            injected = true;
            if (inputSource === "extension") {
              pi.sendUserMessage("INPUT DURING SETTLEMENT");
            } else {
              await new Promise((resolve) =>
                setTimeout(async () => {
                  await h.runtime.session.prompt("INPUT DURING SETTLEMENT");
                  resolve();
                }, 0),
              );
            }
          });
        },
      });
      const sourceFile = h.runtime.session.sessionFile;
      await h.prompt([call("EnterWorktree", { path: f.target })]);
      assert.equal(h.runtime.cwd, f.source);
      assert.equal(restoreState(h.runtime.session.sessionManager), null);
      assert.ok(
        host.SessionManager.open(sourceFile)
          .getBranch()
          .some(
            (entry) =>
              entry.message?.role === "user" &&
              JSON.stringify(entry.message.content).includes(
                "INPUT DURING SETTLEMENT",
              ),
          ),
      );
      assert.equal(
        h.runtime.session.messages.some(
          (message) => message.customType === "mzizzi-worktree-completed",
        ),
        false,
      );
      assert.deepEqual(h.errors, []);
    },
  );
}

hostTest(
  "input after scheduling cancels before replacement and remains in the source transcript",
  async (t) => {
    const f = fixture(t);
    let h;
    let injected = false;
    h = await runtimeHarness(t, f, {
      extension: (pi) => {
        pi.on("tool_result", async (event) => {
          if (event.toolName === "EnterWorktree" && !injected) {
            injected = true;
            await h.runtime.session.prompt("late source input", {
              streamingBehavior: "steer",
            });
          }
        });
      },
    });
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.equal(h.runtime.cwd, f.source);
    assert.equal(restoreState(h.runtime.session.sessionManager), null);
    assert.ok(
      h.runtime.session.messages.some(
        (message) =>
          message.role === "user" &&
          JSON.stringify(message.content).includes("late source input"),
      ),
    );
    assert.equal(
      h.runtime.session.messages.some(
        (message) => message.customType === "mzizzi-worktree-completed",
      ),
      false,
    );
  },
);

hostTest(
  "review return by path restores the exact starting subdirectory",
  async (t) => {
    const f = fixture(t);
    const start = join(f.source, "subdir");
    const h = await runtimeHarness(t, f, { cwd: start });
    await h.prompt([call("EnterWorktree", { path: f.review })]);
    assert.equal(h.runtime.cwd, f.review);
    await h.prompt([call("EnterWorktree", { path: start })]);
    assert.equal(h.runtime.cwd, start);
    assert.equal(restoreState(h.runtime.session.sessionManager).status, "idle");
    assert.deepEqual(h.errors, []);
  },
);

hostTest(
  "input during a later switch guard cannot produce a false completion receipt",
  async (t) => {
    const f = fixture(t);
    let h;
    let injected = false;
    h = await runtimeHarness(t, f, {
      extension: (pi) => {
        pi.on("session_before_switch", async () => {
          if (injected) return;
          injected = true;
          await h.runtime.session.prompt("input during switch guard");
        });
      },
    });
    const source = h.runtime.session.sessionManager;
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.deepEqual(
      await host.SessionManager.list(f.target, source.getSessionDir()),
      [],
    );
    assert.equal(
      h.runtime.session.messages.some(
        (message) => message.customType === "mzizzi-worktree-completed",
      ),
      false,
    );
    assert.ok(
      source
        .getBranch()
        .some(
          (entry) =>
            entry.message?.role === "user" &&
            JSON.stringify(entry.message.content).includes(
              "input during switch guard",
            ),
        ),
    );
    assert.deepEqual(h.errors, []);
    assert.equal(h.runtime.cwd, f.source);
    assert.equal(h.runtime.session.sessionFile, source.getSessionFile());
    await h.prompt([call("probe")]);
    assert.equal(h.seen.at(-1).cwd, f.source);
  },
);

hostTest(
  "default session directories follow destination cwd instead of retaining the source grouping",
  async (t) => {
    const f = fixture(t);
    const source = host.SessionManager.create(f.source);
    source.appendMessage({
      role: "user",
      content: "default directory fixture",
      timestamp: Date.now(),
    });
    const current = await inspectCheckout(f.source);
    const next = prepareReplacement(host.SessionManager, source, {
      id: "default-dir",
      operation: "enter",
      originalCwd: f.source,
      origin: current,
      destinationCwd: f.target,
      target: await inspectCheckout(f.target),
    });
    const destination = host.SessionManager.open(next.file);
    assert.equal(destination.usesDefaultSessionDir(), true);
    assert.equal(dirname(next.file), destination.getSessionDir());
    assert.notEqual(destination.getSessionDir(), source.getSessionDir());
    assert.ok(next.file.startsWith(process.env.PI_CODING_AGENT_DIR));
  },
);

for (const trusted of [false, true]) {
  hostTest(
    `replacement honors destination project trust (${trusted ? "accept" : "decline"})`,
    async (t) => {
      const f = fixture(t);
      mkdirSync(join(f.target, ".pi"));
      writeFileSync(
        join(f.target, ".pi/APPEND_SYSTEM.md"),
        "TRUSTED_DESTINATION_RESOURCE\n",
      );
      const h = await runtimeHarness(t, f, { trust: trusted });
      await h.prompt([call("EnterWorktree", { path: f.target })]);
      assert.equal(h.runtime.cwd, f.target);
      assert.equal(
        h.runtime.session.systemPrompt.includes("TRUSTED_DESTINATION_RESOURCE"),
        trusted,
      );
      assert.deepEqual(h.errors, []);
    },
  );
}

hostTest(
  "extension loads through Pi's real file loader without extra dependencies",
  async (t) => {
    const f = fixture(t);
    const h = await runtimeHarness(t, f, {
      resources: {
        noExtensions: false,
        additionalExtensionPaths: [
          resolve("config/pi/extensions/worktree/index.js"),
        ],
        extensionFactories: [],
      },
    });
    assert.ok(h.runtime.session.getActiveToolNames().includes("EnterWorktree"));
    // Exercise the file-loaded extension's dynamic host import as well as discovery.
    await h.prompt([call("EnterWorktree", { path: f.target })]);
    assert.equal(
      h.runtime.cwd,
      f.target,
      JSON.stringify({
        messages: h.runtime.session.messages,
        errors: h.errors,
        notices: h.notices,
      }),
    );
    assert.deepEqual(h.errors, []);
  },
);
