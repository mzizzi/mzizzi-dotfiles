import { existsSync } from "node:fs";
import { realpath, unlink } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { checkDestination, sameSavedCheckout } from "./git-worktree.js";

export const STATE_TYPE = "mzizzi-worktree-v1";

export function restoreState(manager) {
  const entry = manager
    .getBranch()
    .findLast(
      (item) => item.type === "custom" && item.customType === STATE_TYPE,
    );
  return entry?.data ?? null;
}

export async function returnPoint(ctx, signal) {
  const state = restoreState(ctx.sessionManager);
  if (
    state?.version !== 1 ||
    state.status !== "active" ||
    state.destinationSession !== ctx.sessionManager.getSessionFile() ||
    typeof state.originalCwd !== "string" ||
    !isAbsolute(state.originalCwd) ||
    state.currentCwd !== ctx.cwd
  )
    return null;
  try {
    const point = await checkDestination(ctx.cwd, state.originalCwd, {
      rootOnly: false,
      signal,
    });
    if (
      sameSavedCheckout(state.current, point.source) &&
      sameSavedCheckout(state.origin, point.target) &&
      (await realpath(point.destinationCwd)) === point.destinationCwd
    )
      return point;
  } catch {
    signal?.throwIfAborted();
  }
  return null;
}

export function prepareReplacement(SessionManager, source, intent) {
  const sourceFile = source.getSessionFile();
  if (!sourceFile || !existsSync(sourceFile))
    throw new Error("Worktree switching needs a persisted conversation.");
  // Pi's ReadonlySessionManager does not expose usesDefaultSessionDir().
  const sourceDir = source.getSessionDir();
  const opened = SessionManager.open(sourceFile, sourceDir, source.getCwd());
  const sessionDir = opened.usesDefaultSessionDir() ? undefined : sourceDir;
  const leaf = source.getLeafId();
  const next = SessionManager.forkFrom(
    sourceFile,
    intent.destinationCwd,
    sessionDir,
  );
  if (leaf === null) next.resetLeaf();
  else next.branch(leaf);
  const file = next.getSessionFile();
  const returning = intent.destinationCwd === intent.originalCwd;
  next.appendCustomEntry(STATE_TYPE, {
    version: 1,
    id: intent.id,
    status: returning ? "idle" : "active",
    originalCwd: returning ? null : intent.originalCwd,
    origin: returning ? null : intent.origin,
    currentCwd: intent.destinationCwd,
    current: intent.target,
    destinationSession: file,
  });
  const destinationLeaf = next.getLeafId();
  return {
    file,
    matches(manager) {
      return (
        manager.getSessionFile() === file &&
        restoreState(manager)?.id === intent.id &&
        SessionManager.open(sourceFile).getLeafId() === leaf
      );
    },
    async discardUnused() {
      // Another session can resume the fork while a switch guard runs.
      if (SessionManager.open(file).getLeafId() === destinationLeaf)
        await unlink(file);
    },
  };
}
