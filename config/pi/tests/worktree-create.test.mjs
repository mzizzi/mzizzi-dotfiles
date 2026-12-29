import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { ensureWorktree } from "../extensions/worktree/create.js";
import { checkDestination } from "../extensions/worktree/git-worktree.js";
import { fixture, git } from "./worktree-fixture.mjs";

const namedPath = (source, name) =>
  join(realpathSync(source), ".claude", "worktrees", name);
const registrations = (source) =>
  git(source, "worktree", "list", "--porcelain");
const branches = (source) => git(source, "for-each-ref", "refs/heads");

test("creates at the primary root from local HEAD and runs Git hooks", async (t) => {
  const { dir, source, target } = fixture(t);
  const alias = join(dir, "caller alias");
  symlinkSync(target, alias);
  const file = join(target, "same.txt");
  writeFileSync(file, "committed in feature\n");
  git(target, "commit", "-am", "feature change");
  const head = git(target, "rev-parse", "HEAD");
  assert.notEqual(head, git(source, "rev-parse", "HEAD"));
  writeFileSync(file, "uncommitted in feature\n");
  const hooks = join(dir, "checkout hooks");
  mkdirSync(hooks);
  writeFileSync(
    join(hooks, "post-checkout"),
    '#!/bin/sh\nprintf "%s\n" "$2" "$3" > checkout-hook.txt\n',
    { mode: 0o755 },
  );
  git(source, "config", "core.hooksPath", hooks);

  const destination = namedPath(source, "Feature_1.2");
  assert.deepEqual(await ensureWorktree(join(alias, "subdir"), "Feature_1.2"), {
    ...(await checkDestination(target, destination)),
    createdBranch: "worktree-Feature_1.2",
  });
  assert.equal(
    git(destination, "branch", "--show-current"),
    "worktree-Feature_1.2",
  );
  assert.equal(git(destination, "rev-parse", "HEAD"), head);
  assert.equal(
    readFileSync(join(destination, "same.txt"), "utf8"),
    "committed in feature\n",
  );
  assert.equal(
    readFileSync(join(destination, "checkout-hook.txt"), "utf8"),
    `${head}\n1\n`,
  );
  assert.equal(readFileSync(file, "utf8"), "uncommitted in feature\n");
  assert.equal(git(target, "branch", "--show-current"), "feature");
});

test("reuses a dirty detached worktree even if the named branch exists", async (t) => {
  const { source, target } = fixture(t);
  const destination = namedPath(source, "reuse");
  git(source, "branch", "worktree-reuse");
  git(source, "worktree", "add", "--detach", destination);
  writeFileSync(join(destination, "same.txt"), "tracked edit\n");
  writeFileSync(join(destination, "untracked.txt"), "untracked edit\n");
  const status = git(destination, "status", "--porcelain");
  const before = registrations(source);
  assert.deepEqual(await ensureWorktree(target, "reuse"), {
    ...(await checkDestination(target, destination)),
    createdBranch: null,
  });
  assert.equal(registrations(source), before);
  assert.equal(git(destination, "status", "--porcelain"), status);
  assert.equal(
    readFileSync(join(destination, "same.txt"), "utf8"),
    "tracked edit\n",
  );
  assert.equal(
    readFileSync(join(destination, "untracked.txt"), "utf8"),
    "untracked edit\n",
  );
});

test("rejects unsafe names before making any checkout or branch", async (t) => {
  const { source } = fixture(t);
  const before = branches(source);
  for (const name of [
    undefined,
    "",
    ".",
    "..",
    "/tmp/absolute",
    "../escape",
    "a/b",
    "a\\b",
    "--force",
    "a b",
    "name\n",
    "a..b",
    "name.",
    "name.lock",
  ]) {
    await assert.rejects(
      ensureWorktree(source, name),
      /invalid worktree name/i,
    );
  }
  assert.equal(existsSync(join(source, ".claude")), false);
  assert.equal(branches(source), before);
});

test("rejects symlinks in the named path, even to registered worktrees", async (t) => {
  const { dir, source, target } = fixture(t);
  const destination = namedPath(source, "escape");
  const worktrees = dirname(destination);
  const claude = dirname(worktrees);
  const outside = join(dir, "outside");
  mkdirSync(outside);
  for (const [path, link] of [
    [claude, outside],
    [worktrees, outside],
    [destination, target],
    [destination, join(outside, "missing")],
  ]) {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(link, path);
    await assert.rejects(ensureWorktree(source, "escape"), /symlink/i);
    rmSync(path);
  }
  assert.equal(existsSync(join(outside, "worktrees")), false);
  assert.equal(existsSync(join(outside, "escape")), false);
  assert.equal(git(source, "branch", "--list", "worktree-escape"), "");
});

test("does not adopt an unregistered path or a foreign checkout", async (t) => {
  const { source } = fixture(t);
  const before = registrations(source);
  const destination = namedPath(source, "existing");
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, "unmanaged file\n");
  await assert.rejects(ensureWorktree(source, "existing"), /not a file/i);
  assert.equal(readFileSync(destination, "utf8"), "unmanaged file\n");
  rmSync(destination);
  mkdirSync(destination);
  await assert.rejects(
    ensureWorktree(source, "existing"),
    /registered worktree root/i,
  );
  git(destination, "init", "-b", "main");
  writeFileSync(join(destination, "keep.txt"), "leave this alone\n");
  await assert.rejects(
    ensureWorktree(source, "existing"),
    /not a named worktree in this Git repository/i,
  );
  assert.equal(
    readFileSync(join(destination, "keep.txt"), "utf8"),
    "leave this alone\n",
  );
  assert.equal(registrations(source), before);
  assert.equal(git(source, "branch", "--list", "worktree-existing"), "");
});

test("rejects a registered destination with a copied .git file", async (t) => {
  const { source, target } = fixture(t);
  const destination = namedPath(source, "copied");
  git(source, "worktree", "add", "--detach", destination);
  copyFileSync(join(target, ".git"), join(destination, ".git"));
  await assert.rejects(
    ensureWorktree(source, "copied"),
    /points to another checkout/i,
  );
  await assert.rejects(
    ensureWorktree(destination, "from-copied"),
    /points to another checkout/i,
  );
  assert.equal(existsSync(namedPath(source, "from-copied")), false);
});

test("rejects stale registrations and existing branch conflicts", async (t) => {
  const { source } = fixture(t);
  const missing = namedPath(source, "missing");
  git(source, "worktree", "add", "--detach", missing);
  rmSync(missing, { recursive: true });
  git(source, "branch", "worktree-conflict");
  git(source, "commit", "--allow-empty", "-m", "advance source HEAD");
  const before = {
    worktrees: registrations(source),
    branches: branches(source),
  };
  await assert.rejects(
    ensureWorktree(source, "missing"),
    /registration.*missing/i,
  );
  await assert.rejects(
    ensureWorktree(source, "conflict"),
    /branch.*already exists/i,
  );
  assert.equal(registrations(source), before.worktrees);
  assert.equal(branches(source), before.branches);
  assert.equal(existsSync(missing), false);
  assert.equal(existsSync(namedPath(source, "conflict")), false);
});

test("rejects inherited Git checkout overrides before creating a branch", async (t) => {
  const { source, target } = fixture(t);
  const foreign = fixture(t);
  const destination = namedPath(source, "local");
  const overrides = {
    GIT_DIR: join(foreign.source, ".git"),
    GIT_WORK_TREE: foreign.source,
  };
  const previous = Object.keys(overrides).map((key) => [key, process.env[key]]);
  try {
    Object.assign(process.env, overrides);
    await assert.rejects(
      ensureWorktree(target, "local"),
      /Unset Git overrides/,
    );
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(git(foreign.source, "branch", "--list", "worktree-local"), "");
  assert.equal(git(source, "branch", "--list", "worktree-local"), "");
  assert.equal(existsSync(destination), false);
});

test("cancellation at the end of inspection prevents Git writes", async (t) => {
  const { source } = fixture(t);
  const before = branches(source);
  await assert.rejects(
    ensureWorktree(source, "cancelled", undefined, () => {
      throw new Error("new input");
    }),
    /new input/,
  );
  assert.equal(branches(source), before);
  assert.equal(existsSync(namedPath(source, "cancelled")), false);
});

test("rejects an aborted request or an unborn HEAD", async (t) => {
  const { dir, source } = fixture(t);
  await assert.rejects(ensureWorktree(source, "aborted", AbortSignal.abort()), {
    name: "AbortError",
  });
  assert.equal(existsSync(join(source, ".claude")), false);

  const empty = join(dir, "unborn");
  mkdirSync(empty);
  git(empty, "init", "-b", "main");
  await assert.rejects(
    ensureWorktree(empty, "no-head"),
    /HEAD\^\{commit\}|Needed a single revision|registration/i,
  );
  assert.equal(existsSync(join(empty, ".claude")), false);
  assert.equal(branches(empty), "");
});
