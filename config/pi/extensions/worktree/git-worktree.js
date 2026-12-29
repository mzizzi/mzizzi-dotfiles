import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { runGit } from "./git.js";

export function containsPath(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function git(cwd, args, { signal } = {}) {
  try {
    const { stdout } = await runGit(cwd, args, {
      signal,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(
      `Git inspection failed in ${cwd}: ${error.stderr || error.message}`,
    );
  }
}

export const line = (text) => text.replace(/\r?\n$/, "");

export function parseWorktrees(output) {
  const trees = [];
  let tree;
  for (const field of output.split("\0")) {
    if (!field) continue;
    if (field.startsWith("worktree ")) {
      tree = { path: field.slice(9) };
      trees.push(tree);
    } else if (!tree) {
      throw new Error("Invalid Git worktree registration output.");
    } else if (field.startsWith("HEAD ")) tree.head = field.slice(5);
    else if (field.startsWith("branch ")) tree.branch = field.slice(7);
    else if (field === "detached") tree.detached = true;
    else if (field === "bare") tree.bare = true;
    else if (field.startsWith("prunable")) tree.prunable = true;
  }
  return trees;
}

export async function rejectGitOverrides(cwd, signal) {
  const localVars = await git(cwd, ["rev-parse", "--local-env-vars"], {
    signal,
  });
  const overrides = line(localVars)
    .split(/\r?\n/)
    .filter((key) => process.env[key] !== undefined);
  if (overrides.length)
    throw new Error(
      `Unset Git overrides (${overrides.join(", ")}) before retrying.`,
    );
}

export async function readCheckout(cwd, { rootOnly = false, signal } = {}) {
  const canonical = await realpath(cwd);
  const inspect = (args) => git(canonical, args, { signal });
  const root = await realpath(
    line(
      await inspect(["rev-parse", "--path-format=absolute", "--show-toplevel"]),
    ),
  );
  if (rootOnly && canonical !== root)
    throw new Error(
      "EnterWorktree path must name a registered worktree root, not a subdirectory.",
    );
  const commonDir = await realpath(
    line(
      await inspect([
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]),
    ),
  );
  const gitDir = await realpath(
    line(await inspect(["rev-parse", "--absolute-git-dir"])),
  );
  const records = parseWorktrees(
    await inspect(["worktree", "list", "--porcelain", "-z"]),
  );
  const matches = [];
  for (const record of records) {
    // Missing unrelated registrations must not prevent entry into a valid checkout.
    let registeredPath;
    try {
      registeredPath = await realpath(record.path);
    } catch {
      continue;
    }
    if (registeredPath === root) matches.push(record);
  }
  if (
    matches.length !== 1 ||
    matches[0].bare ||
    matches[0].prunable ||
    !matches[0].head
  )
    throw new Error(
      "Worktree registration is missing, stale, bare, or ambiguous.",
    );
  if (matches[0] !== records[0])
    await checkWorktreeBacklink({ commonDir, gitDir, root });
  return { canonical, root, commonDir, gitDir, record: matches[0], records };
}

/** Inspect a registered checkout, optionally requiring its root directory. */
export async function inspectCheckout(cwd, { rootOnly = false, signal } = {}) {
  return checkoutIdentity(await readCheckout(cwd, { rootOnly, signal }));
}

export async function checkoutIdentity({ root, commonDir, gitDir, record }) {
  const rootStat = await stat(root, { bigint: true });
  const gitStat = await stat(gitDir, { bigint: true });
  return {
    identity: `${rootStat.dev}:${rootStat.ino}/${gitStat.dev}:${gitStat.ino}`,
    root,
    commonDir,
    gitDir,
    branch: record.branch?.replace(/^refs\/heads\//, "") ?? null,
    detached: record.detached === true,
  };
}

export async function isDirty(root, signal) {
  const status = await git(
    root,
    ["status", "--porcelain=v1", "-z", "--untracked-files=normal"],
    { signal },
  );
  return status.length > 0;
}

async function checkWorktreeBacklink({ commonDir, gitDir, root }) {
  if (gitDir === commonDir)
    throw new Error(
      `Checkout is not linked to its worktree registration: ${root}`,
    );
  // A copied .git file can look registered while pointing at another worktree.
  const gitFile = line(await readFile(join(gitDir, "gitdir"), "utf8"));
  if ((await realpath(resolve(gitDir, gitFile))) !== join(root, ".git"))
    throw new Error(
      `Worktree registration points to another checkout: ${root}`,
    );
}

function samePaths(a, b) {
  return (
    a.root === b.root && a.commonDir === b.commonDir && a.gitDir === b.gitDir
  );
}

export function sameCheckout(a, b) {
  return !!a?.identity && a.identity === b?.identity && samePaths(a, b);
}

// A remount can change device numbers between sessions.
export function sameSavedCheckout(saved, actual) {
  const inodes = (identity) =>
    /^\d+:(\d+)\/\d+:(\d+)$/.exec(identity)?.slice(1).join("/");
  const recorded = inodes(saved?.identity);
  return (
    !!recorded &&
    recorded === inodes(actual.identity) &&
    samePaths(saved, actual)
  );
}

export async function checkDestination(
  cwd,
  path,
  { rootOnly = true, signal } = {},
) {
  await rejectGitOverrides(cwd, signal);
  const source = await inspectCheckout(cwd, { signal });
  const destinationCwd = resolve(cwd, path);
  const target = await inspectCheckout(destinationCwd, { rootOnly, signal });
  if (source.commonDir !== target.commonDir)
    throw new Error("Destination belongs to a different Git repository.");
  return {
    source,
    target,
    destinationCwd: rootOnly ? target.root : destinationCwd,
  };
}
