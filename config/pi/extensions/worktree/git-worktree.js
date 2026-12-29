import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { runGit } from "./git.js";

export const WORKTREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function containsPath(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function git(cwd, args, { signal, write = false } = {}) {
  try {
    const { stdout } = await runGit(cwd, args, {
      signal,
      timeout: write ? 0 : undefined,
      env: write ? process.env : { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    return stdout;
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(
      `Git ${write ? "worktree creation" : "inspection"} failed in ${cwd}: ${error.stderr || error.message}`,
    );
  }
}

const line = (text) => text.replace(/\r?\n$/, "");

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

async function readCheckout(cwd, { rootOnly = false, signal } = {}) {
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
  const { root, commonDir, gitDir, record } = await readCheckout(cwd, {
    rootOnly,
    signal,
  });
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

async function worktreePathExists(paths) {
  for (const path of paths) {
    try {
      if (!(await lstat(path)).isDirectory())
        throw new Error(
          `Worktree path must be a directory, not a file or symlink: ${path}`,
        );
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  }
  return true;
}

export async function ensureWorktree(cwd, name, signal) {
  signal?.throwIfAborted();
  if (typeof name !== "string" || !WORKTREE_NAME.test(name))
    throw new Error(
      "Invalid worktree name: use letters, digits, dots, underscores, or hyphens, starting with a letter or digit.",
    );

  await rejectGitOverrides(cwd, signal);
  const options = { signal };
  const source = await readCheckout(cwd, options);
  if (!containsPath(source.root, source.canonical))
    throw new Error(
      "Source directory lies outside the registered Git checkout.",
    );
  const branch = `worktree-${name}`;
  try {
    await git(
      source.root,
      ["check-ref-format", `refs/heads/${branch}`],
      options,
    );
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`Invalid worktree name for Git: ${name}`, { cause: error });
  }

  // The primary checkout is the first entry in Git's worktree list.
  const [main] = source.records;
  if (main.bare || main.prunable || !main.head)
    throw new Error("Named worktrees require a usable primary checkout.");
  const primary = await realpath(main.path);
  const mainCheckout =
    primary === source.root
      ? source
      : await readCheckout(primary, { ...options, rootOnly: true });
  if (
    mainCheckout.commonDir !== source.commonDir ||
    mainCheckout.gitDir !== source.commonDir
  )
    throw new Error("Primary checkout does not match this Git repository.");

  const claude = join(primary, ".claude");
  const worktrees = join(claude, "worktrees");
  const destination = join(worktrees, name);
  const paths = [claude, worktrees, destination];
  if (!(await worktreePathExists(paths))) {
    if (source.records.some((record) => resolve(record.path) === destination))
      throw new Error(
        `Worktree registration exists but its checkout is missing: ${destination}`,
      );
    const head = line(
      await git(
        source.root,
        ["rev-parse", "--verify", "HEAD^{commit}"],
        options,
      ),
    );
    if (await worktreePathExists(paths))
      throw new Error(`Worktree path appeared before creation: ${destination}`);
    signal?.throwIfAborted();
    await git(
      source.root,
      ["worktree", "add", "-b", branch, "--", destination, head],
      { ...options, write: true },
    );
    if (!(await worktreePathExists(paths)))
      throw new Error(`New worktree is missing: ${destination}`);
  }

  const target = await readCheckout(destination, {
    ...options,
    rootOnly: true,
  });
  if (target.root !== destination || target.commonDir !== source.commonDir)
    throw new Error(
      `Destination is not a named worktree in this Git repository: ${destination}`,
    );
  signal?.throwIfAborted();
  return target.root;
}

function samePaths(a, b) {
  return (
    a.root === b.root && a.commonDir === b.commonDir && a.gitDir === b.gitDir
  );
}

export function sameCheckout(a, b) {
  return !!a?.identity && a.identity === b?.identity && samePaths(a, b);
}

// Only saved identities tolerate device renumbering after a remount.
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
