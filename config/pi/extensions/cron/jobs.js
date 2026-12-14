import { randomBytes } from "node:crypto";

export const STATE_TYPE = "mzizzi-cron-v1";
const MAX_JOBS = 50;
// Wait after a turn settles or input arrives, and between idle checks while a prompt waits.
// The wait lets a user prompt or a worktree switch start first.
const RECHECK_MS = 1_000;
// Node timers stop during system sleep and ignore clock changes, so re-read the clock this often.
const MAX_TIMER_MS = 60_000;

/**
 * A job is `{ id, cron, prompt, recurring, nextRun }`. It is waiting while `nextRun` is in the past.
 * @param {import("@earendil-works/pi-coding-agent").ExtensionAPI} pi
 * @param {(cron: string, after: number) => number} nextRun epoch milliseconds; throws on a bad expression
 */
export function registerCron(pi, nextRun) {
  if (process.env.PI_SUBAGENT_CHILD === "1") return;
  let jobs = [];
  let timer;
  // The session context while jobs can fire. Undefined in headless runs and after shutdown.
  let session;

  function save(ctx, next) {
    pi.appendEntry(STATE_TYPE, {
      sessionId: ctx.sessionManager.getSessionId(),
      jobs: next,
    });
  }

  function arm(minDelay = 0) {
    clearTimeout(timer);
    if (!session || !jobs.length) return;
    const untilNext = Math.min(...jobs.map((job) => job.nextRun)) - Date.now();
    timer = setTimeout(
      deliverDue,
      Math.max(minDelay, Math.min(untilNext, MAX_TIMER_MS)),
    );
    timer.unref();
  }

  function deliverDue() {
    let delay = 0;
    try {
      const now = Date.now();
      const due = jobs
        .filter((job) => job.nextRun <= now)
        .sort((a, b) => a.nextRun - b.nextRun)[0];
      if (!due) return;
      delay = RECHECK_MS;
      if (!session.isIdle()) return;
      jobs = due.recurring
        ? jobs.map((job) =>
            job === due ? { ...job, nextRun: nextRun(job.cron, now) } : job,
          )
        : jobs.filter((job) => job !== due);
      save(session, jobs);
      pi.sendUserMessage(due.prompt, {
        // Queues the prompt if a user prompt starts a run first.
        deliverAs: "followUp",
        expandPromptTemplates: true,
      });
    } catch (error) {
      // An error thrown from a timer would end the Pi process.
      session.ui.notify(`Cron job failed: ${error.message}`, "error");
    } finally {
      arm(delay);
    }
  }

  pi.on("session_start", (event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    // Forks copy entries, so match the session. Read all branches: /tree does not change jobs.
    jobs =
      ctx.sessionManager
        .getEntries()
        .findLast(
          (entry) =>
            entry.type === "custom" &&
            entry.customType === STATE_TYPE &&
            entry.data.sessionId === sessionId,
        )?.data.jobs ?? [];
    if (!ctx.hasUI) return;
    session = ctx;
    if (event.reason !== "reload") skipMissed(ctx);
    arm(RECHECK_MS);
  });

  function skipMissed(ctx) {
    const now = Date.now();
    const missed = jobs.filter((job) => job.nextRun <= now);
    if (!missed.length) return;
    jobs = jobs
      .filter((job) => job.recurring || !missed.includes(job))
      .map((job) =>
        missed.includes(job) ? { ...job, nextRun: nextRun(job.cron, now) } : job,
      );
    save(ctx, jobs);
    for (const job of missed.filter((job) => !job.recurring))
      ctx.ui.notify(
        `Cron job ${job.id} was due ${new Date(job.nextRun)} while Pi was closed. It did not run and is deleted. Prompt: ${JSON.stringify(job.prompt)}`,
        "warning",
      );
  }

  pi.on("session_shutdown", () => {
    session = undefined;
    clearTimeout(timer);
  });
  pi.on("agent_settled", () => arm(RECHECK_MS));
  pi.on("input", () => arm(RECHECK_MS));

  function register(name, description, properties, required, run) {
    pi.registerTool({
      name,
      label: name,
      description,
      parameters: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return {
          content: [{ type: "text", text: run(params, ctx) }],
          details: undefined,
        };
      },
    });
  }

  function replaceJobs(ctx, next) {
    save(ctx, next);
    jobs = next;
    arm();
  }

  register(
    "CronCreate",
    `Schedule a prompt for this session. It arrives as a user message once the session is idle. Jobs fire only while this session is open in Pi and do not follow EnterWorktree, ExitWorktree, or a fork; create them again there. Limit: ${MAX_JOBS} jobs.`,
    {
      cron: {
        type: "string",
        description:
          "5-field cron in local time: minute hour day-of-month month day-of-week.",
      },
      prompt: { type: "string", pattern: "\\S" },
      recurring: {
        type: "boolean",
        default: true,
        description: "false runs the prompt once, at the next match.",
      },
    },
    ["cron", "prompt"],
    ({ cron, prompt, recurring = true }, ctx) => {
      if (!session)
        throw new Error(
          "Cron jobs need a session that stays open. This run has no UI.",
        );
      if (jobs.length >= MAX_JOBS)
        throw new Error(
          `Job limit reached (${MAX_JOBS}). Remove jobs with CronDelete.`,
        );
      const job = {
        id: randomBytes(4).toString("hex"),
        cron,
        prompt,
        recurring,
        nextRun: nextRun(cron, Date.now()),
      };
      replaceJobs(ctx, [...jobs, job]);
      return `Created ${recurring ? "recurring" : "one-shot"} job ${job.id}. Next run: ${new Date(job.nextRun)}.`;
    },
  );

  register(
    "CronList",
    "List the cron jobs of this session.",
    {},
    [],
    () => {
      if (!jobs.length) return "No cron jobs.";
      const now = Date.now();
      return JSON.stringify(
        jobs.map((job) => ({
          ...job,
          nextRun:
            job.nextRun <= now
              ? "waiting for the session to be idle"
              : String(new Date(job.nextRun)),
        })),
        null,
        2,
      );
    },
  );

  register(
    "CronDelete",
    "Delete a cron job, including a prompt that is waiting to run.",
    { id: { type: "string", description: "Job ID from CronCreate." } },
    ["id"],
    ({ id }, ctx) => {
      if (!jobs.some((job) => job.id === id))
        throw new Error(`Cron job ${id} not found`);
      replaceJobs(
        ctx,
        jobs.filter((job) => job.id !== id),
      );
      return `Deleted job ${id}.`;
    },
  );
}
