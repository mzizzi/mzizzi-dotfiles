import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { runGit } from "./git.js";
import {
  containsPath,
  inspectCheckout,
  rejectGitOverrides,
  sameCheckout,
} from "./git-worktree.js";

function removalGit(cwd, args, input) {
  return runGit(cwd, args, {
    input,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" },
  });
}

async function inspectGit(cwd, args, input) {
  const { stdout, stderr } = await removalGit(cwd, args, input);
  if (stderr.trim()) throw new Error(stderr.trim());
  return stdout;
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return false;
  }
}

async function checkGitState(gitDir) {
  if (await exists(join(gitDir, "locked"))) {
    throw new Error(
      "The worktree is locked. Review its lock before unlocking it and retrying.",
    );
  }
  for (const marker of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_START",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
    "index.lock",
    "HEAD.lock",
  ]) {
    if (await exists(join(gitDir, marker))) {
      throw new Error(
        `Git state ${marker} is present. Finish or resolve the Git operation before retrying.`,
      );
    }
  }
}

async function readTrackedFiles(root) {
  const index = await inspectGit(root, ["ls-files", "--stage", "-v", "-z"]);
  const tracked = new Set();
  for (const entry of index.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const [flag, mode] = entry.slice(0, tab).split(" ");
    if (mode === "160000") {
      throw new Error(
        "The worktree contains submodules. Keep it and review the submodules before manual removal.",
      );
    }
    if (flag === "S" || /^[a-z]$/.test(flag)) {
      throw new Error(
        "The index has skip-worktree or assume-unchanged entries. Review the files and clear those flags before retrying.",
      );
    }
    if (tab < 0 || flag !== "H") {
      throw new Error(
        "The index has unresolved entries. Review git status before retrying.",
      );
    }
    tracked.add(entry.slice(tab + 1));
  }
  return tracked;
}

async function checkFiles(root, tracked, prefix = "") {
  for (const entry of await readdir(join(root, prefix), {
    withFileTypes: true,
  })) {
    const path = prefix + entry.name;
    if (path === ".git" && entry.isFile()) continue;
    if (!entry.name.includes("\uFFFD") && path !== ".git") {
      if (entry.isDirectory()) {
        await checkFiles(root, tracked, `${path}/`);
        continue;
      }
      if ((entry.isFile() || entry.isSymbolicLink()) && tracked.has(path))
        continue;
    }
    throw new Error(
      `The worktree contains an untracked, ignored, or unsupported entry (${JSON.stringify(path)}). Save or move it before retrying.`,
    );
  }
}

async function checkCommits(root, detached) {
  if (detached) {
    const branches = await inspectGit(root, [
      "--no-replace-objects",
      "for-each-ref",
      "--contains=HEAD",
      "--format=%(refname)",
      "refs/heads/",
    ]);
    if (!branches.trim()) {
      throw new Error(
        "Detached HEAD is not reachable from any local branch. Create a branch at HEAD before retrying.",
      );
    }
  }

  // Removal also deletes this checkout's HEAD reflog.
  const reflog = await inspectGit(root, [
    "--no-replace-objects",
    "reflog",
    "show",
    "--format=%H",
    "HEAD",
  ]);
  if (reflog) {
    const unanchored = await inspectGit(
      root,
      [
        "--no-replace-objects",
        "rev-list",
        "--max-count=1",
        "--not",
        "--branches",
        "--stdin",
      ],
      reflog,
    );
    if (unanchored.trim()) {
      throw new Error(
        `The worktree history contains a commit not reachable from a local branch (${unanchored.trim()}). Save it to a branch before retrying.`,
      );
    }
  }
}

async function checkWorktreeState({ root, gitDir, detached }) {
  await checkGitState(gitDir);
  await checkCommits(root, detached);
  const tracked = await readTrackedFiles(root);
  const status = await inspectGit(root, [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.fileMode=true",
    "-c",
    "core.checkStat=default",
    "-c",
    "core.trustCtime=true",
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=no",
    "--ignore-submodules=none",
  ]);
  if (status) {
    throw new Error(
      "The worktree has tracked changes. Save or commit them before retrying.",
    );
  }
  // Git ignores some entries even during a non-forced removal (e.g. sockets).
  await checkFiles(root, tracked);
}

/** Remove an exited checkout from the returned directory. Reject if removal is unsafe. */
export async function removeWorktree(cwd, checkout) {
  let returnedCwd;
  let source;
  try {
    returnedCwd = await realpath(cwd);
    await rejectGitOverrides(returnedCwd);

    try {
      source = await inspectCheckout(checkout.root);
    } catch (error) {
      throw new Error(
        `Cannot check the checkout to remove (${checkout.root}). Check its path and git worktree list before retrying: ${error.message}`,
        { cause: error },
      );
    }
    if (!sameCheckout(checkout, source)) {
      throw new Error(
        `The checkout identity changed at ${checkout.root}. Keep the worktree and check its registration manually.`,
      );
    }
    if (source.gitDir === source.commonDir) {
      throw new Error(
        "The primary checkout cannot be removed. Exit a linked worktree instead.",
      );
    }
    if (
      containsPath(source.root, returnedCwd) ||
      containsPath(source.root, await realpath(process.cwd()))
    ) {
      throw new Error(
        "The current directory is inside the worktree. Leave it before retrying.",
      );
    }
    const returned = await inspectCheckout(returnedCwd);
    if (returned.commonDir !== source.commonDir) {
      throw new Error(
        "The returned directory is in a different Git repository. Return to a checkout in the same repository.",
      );
    }
    await checkWorktreeState(source);
  } catch (error) {
    throw new Error(
      `Worktree removal refused: ${error.stderr?.trim() || error.message}`,
      { cause: error },
    );
  }

  try {
    await removalGit(returnedCwd, ["worktree", "remove", "--", source.root]);
  } catch (error) {
    throw new Error(
      `Git could not remove the worktree: ${error.stderr?.trim() || error.message}. Check git worktree list and the checkout before retrying.`,
      { cause: error },
    );
  }
}
