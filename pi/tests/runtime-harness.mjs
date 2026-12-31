import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import tasks from "../extensions/tasks/index.js";
import worktree from "../extensions/worktree/index.js";
import { response, scriptedProvider } from "./fixtures/scripted-response.mjs";

let hostPath = process.env.PI_WORKTREE_HOST;
if (!hostPath) {
  try {
    const cli = realpathSync(
      execFileSync("which", ["pi"], { encoding: "utf8" }).trim(),
    );
    hostPath = join(dirname(cli), "index.js");
  } catch {
    /* No installed host: unit tests still run. */
  }
}
export const host = hostPath ? await import(pathToFileURL(hostPath)) : undefined;
export const hostTest = (name, fn) =>
  test(
    name,
    {
      skip: !host && "Install Pi 1.5.0+ to run real-host contract tests",
      timeout: 30_000,
    },
    fn,
  );

export const call = (name, args = {}, id = `${name}-${Math.random()}`) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

export function createModelRuntime(agentDir) {
  return host.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
}

export async function runtimeHarness(t, f, options = {}) {
  const {
    SettingsManager,
    SessionManager,
    createAgentSessionServices,
    createAgentSessionFromServices,
    createAgentSessionRuntime,
  } = host;
  const agentDir = join(f.dir, "agent");
  mkdirSync(agentDir, { recursive: true });
  const modelRuntime = await createModelRuntime(agentDir);
  const responses = [];
  modelRuntime.registerProvider(
    "worktree-fixture",
    scriptedProvider("Local fixture", (model, context) => {
      options.onRequest?.(context);
      return response(
        responses.shift() ?? [{ type: "text", text: "fixture complete" }],
        model,
      );
    }),
  );
  const model = modelRuntime.getModel("worktree-fixture", "local");
  const events = [];
  const errors = [];
  const notices = [];
  const seen = [];
  let runtime;
  let failReplacement = false;
  let cancelSwitch = false;
  let transitionFinished;
  const prompts = [];
  const settingsManager = SettingsManager.inMemory({
    packages: options.packages ?? [],
    compaction: { enabled: false },
    retry: { enabled: false },
    cacheWarming: { enabled: false },
    defaultProjectTrust: "never",
  });
  const extension = (pi) => {
    worktree(pi, async () => host);
    tasks(pi);
    pi.registerTool({
      name: "probe",
      label: "probe",
      description: "Check fixture cwd",
      parameters: { type: "object", properties: {} },
      async execute(_id, _args, _signal, _update, ctx) {
        seen.push({
          cwd: ctx.cwd,
          content: readFileSync(join(ctx.cwd, "same.txt"), "utf8"),
        });
        return {
          content: [{ type: "text", text: ctx.cwd }],
          details: {},
          terminate: true,
        };
      },
    });
    pi.on("session_before_switch", () =>
      cancelSwitch ? { cancel: true } : undefined,
    );
    options.extension?.(pi);
  };
  const create = async ({ cwd, sessionManager, sessionStartEvent }) => {
    if (failReplacement)
      throw new Error("fixture replacement construction failure");
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      modelRuntime,
      settingsManager,
      resourceLoaderReloadOptions: {
        resolveProjectTrust: async () => options.trust === true,
      },
      resourceLoaderOptions: {
        noExtensions: true,
        noPromptTemplates: true,
        noThemes: true,
        extensionFactories: [extension, ...(options.mcp ? [host.createMcpExtension({
          loadConfig: () => ({ servers: [options.mcp], errors: [] }),
          logPath: join(agentDir, "mcp.log"),
        })] : [])],
        ...options.resources,
      },
    });
    const loaded = services.resourceLoader.getExtensions();
    assert.deepEqual(loaded.errors, []);
    for (const extension of loaded.extensions) {
      const command = extension.commands.get("mzizzi-worktree-transition");
      if (!command) continue;
      const handler = command.handler;
      command.handler = async (args, ctx) => {
        try {
          return await handler(args, ctx);
        } finally {
          if (args.trim().endsWith(" commit")) transitionFinished?.();
        }
      };
    }
    const result = await createAgentSessionFromServices({
      services,
      sessionManager,
      sessionStartEvent,
      model,
      thinkingLevel: "off",
      tools: [
        "read",
        "write",
        "edit",
        "bash",
        "grep",
        "find",
        "ls",
        "EnterWorktree",
        "ExitWorktree",
        "TaskCreate",
        "TaskList",
        "TaskGet",
        "TaskUpdate",
        "probe",
        ...(options.tools ?? []),
      ],
    });
    return { ...result, services, diagnostics: [] };
  };
  const source = options.cwd ?? f.source;
  runtime = await createAgentSessionRuntime(create, {
    cwd: source,
    agentDir,
    sessionManager:
      options.manager ?? SessionManager.create(source, join(f.dir, "sessions")),
  });
  const bind = async (session) => {
    session.subscribe((event) => events.push(event));
    await session.bindExtensions({
      mode: "tui",
      uiContext: {
        confirm: async (title) => {
          prompts.push(title);
          return false;
        },
        select: async (title) => {
          prompts.push(title);
          return undefined;
        },
        notify: (message) => notices.push(message),
        setWidget() {},
        setStatus() {},
      },
      onError: (error) => errors.push(error),
      commandContextActions: {
        waitForIdle: () => session.waitForIdle(),
        switchSession: (...args) => runtime.switchSession(...args),
        newSession: (...args) => runtime.newSession(...args),
        fork: (...args) => runtime.fork(...args),
        navigateTree: (...args) => session.navigateTree(...args),
        reload: async () => {
          throw new Error("Reload is outside this harness");
        },
      },
    });
  };
  runtime.setRebindSession(bind);
  await bind(runtime.session);
  t.after(() => runtime.dispose());
  return {
    runtime,
    responses,
    events,
    seen,
    errors,
    notices,
    prompts,
    async prompt(content, request = "fixture request") {
      const commandDone = new Promise((resolve) => {
        transitionFinished = resolve;
      });
      const source = runtime.session;
      responses.push(content);
      await source.prompt(request);
      const last = source.messages.at(-1);
      if (last?.role === "toolResult" && last.details?.transitionId)
        await commandDone;
      await runtime.session.waitForIdle();
      transitionFinished = undefined;
    },
    failReplacement: () => {
      failReplacement = true;
    },
    cancelSwitch: () => {
      cancelSwitch = true;
    },
  };
}
