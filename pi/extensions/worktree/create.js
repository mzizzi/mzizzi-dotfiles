import { lstat, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runGit } from "./git.js";
import {
  checkoutIdentity,
  containsPath,
  git,
  line,
  readCheckout,
  rejectGitOverrides,
} from "./git-worktree.js";

export const WORKTREE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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

export async function ensureWorktree(cwd, name, signal, beforeCreate) {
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
  const create = !(await worktreePathExists(paths));
  if (create) {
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
    beforeCreate?.();
    try {
      await runGit(
        source.root,
        ["worktree", "add", "-b", branch, "--", destination, head],
        { signal, timeout: 0 },
      );
    } catch (error) {
      signal?.throwIfAborted();
      throw new Error(
        `Git worktree creation failed in ${source.root}: ${error.stderr || error.message}`,
        { cause: error },
      );
    }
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
  return {
    source: await checkoutIdentity(source),
    target: await checkoutIdentity(target),
    destinationCwd: target.root,
    createdBranch: create ? branch : null,
  };
}
