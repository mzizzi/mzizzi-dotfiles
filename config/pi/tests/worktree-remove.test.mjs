import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { inspectCheckout } from "../extensions/worktree/git-worktree.js";
import { removeWorktree } from "../extensions/worktree/remove.js";
import { fixture, git } from "./worktree-fixture.mjs";

async function assertKept(cwd, checkout, reason) {
  await assert.rejects(removeWorktree(cwd, checkout), reason);
  assert.ok(existsSync(join(checkout.root, "same.txt")));
  assert.equal(
    (await inspectCheckout(checkout.root)).identity,
    checkout.identity,
  );
}

test("removes a clean linked checkout from the return subdirectory without deleting any branches", async (t) => {
  const f = fixture(t);
  git(f.target, "commit", "--allow-empty", "-m", "unmerged feature commit");
  const refs = git(f.source, "show-ref", "--heads");
  const checkout = await inspectCheckout(f.target);

  await removeWorktree(join(f.source, "subdir"), checkout);

  assert.equal(existsSync(f.target), false);
  assert.equal(existsSync(checkout.gitDir), false);
  assert.equal(git(f.source, "show-ref", "--heads"), refs);
  assert.equal(
    readFileSync(join(f.source, "subdir/kept.txt"), "utf8"),
    "subdirectory\n",
  );
  assert.ok(existsSync(f.review));
});

test("refuses the primary checkout even when returning to a linked checkout", async (t) => {
  const f = fixture(t);
  await assertKept(
    f.target,
    await inspectCheckout(f.source),
    /primary checkout/,
  );
});

test("refuses current and ancestor directories, including a symlink to a subdirectory", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  const link = join(f.dir, "link to checkout");
  symlinkSync(join(f.target, "subdir"), link, "dir");

  await assertKept(f.target, checkout, /current directory/);
  await assertKept(link, checkout, /current directory/);
});

test("a copied .git file cannot redirect removal checks to a sibling", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  const registrations = git(f.source, "worktree", "list", "--porcelain");
  cpSync(join(f.review, ".git"), join(f.target, ".git"));
  await assert.rejects(inspectCheckout(f.target), /points to another checkout/);
  await assert.rejects(
    removeWorktree(f.source, checkout),
    /points to another checkout/,
  );
  assert.equal(git(f.source, "worktree", "list", "--porcelain"), registrations);
});

test("refuses a locked checkout", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  git(f.source, "worktree", "lock", "--reason", "fixture is in use", f.target);
  await assertKept(f.source, checkout, /locked/);
});

test("refuses a different repository", async (t) => {
  const f = fixture(t);
  const other = fixture(t);
  await assertKept(
    other.source,
    await inspectCheckout(f.target),
    /different Git repository/,
  );
});

test("refuses a different directory at the registered checkout path", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  const backup = join(f.dir, "original feature tree");
  renameSync(f.target, backup);
  cpSync(backup, f.target, { recursive: true });
  const replacement = await inspectCheckout(f.target);
  assert.notEqual(replacement.identity, checkout.identity);

  await assert.rejects(removeWorktree(f.source, checkout), /identity changed/);
  assert.equal(
    (await inspectCheckout(f.target)).identity,
    replacement.identity,
  );
  assert.ok(existsSync(join(backup, "same.txt")));
});

test("refuses a checkout whose registration was pruned", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  const moved = join(f.dir, "moved feature tree");
  renameSync(f.target, moved);
  git(f.source, "worktree", "prune", "--expire=now");
  renameSync(moved, f.target);

  await assert.rejects(
    removeWorktree(f.source, checkout),
    /Check its path and git worktree list/,
  );
  assert.ok(existsSync(join(f.target, "same.txt")));
});

for (const kind of ["unstaged", "staged", "untracked", "ignored"]) {
  test(`keeps ${kind} files`, async (t) => {
    const f = fixture(t);
    const checkout = await inspectCheckout(f.target);
    const name = ["unstaged", "staged"].includes(kind)
      ? "same.txt"
      : "local data.txt";
    if (kind === "ignored") {
      writeFileSync(join(checkout.commonDir, "info/exclude"), `/${name}\n`);
    }
    git(f.source, "config", "status.showUntrackedFiles", "no");
    const file = join(f.target, name);
    writeFileSync(file, "local data\n");
    if (kind === "staged") git(f.target, "add", name);

    const reason = ["staged", "unstaged"].includes(kind)
      ? /tracked changes/
      : /untracked, ignored/;
    await assertKept(f.source, checkout, reason);
    assert.equal(readFileSync(file, "utf8"), "local data\n");
  });
}

test("keeps a differently cased untracked file even when core.ignoreCase is set", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  git(f.source, "config", "core.ignoreCase", "true");
  const extra = join(f.target, "SAME.txt");
  if (existsSync(extra))
    return t.skip("fixture filesystem is case-insensitive");
  writeFileSync(extra, "local data\n");
  await assertKept(f.source, checkout, /untracked, ignored/);
  assert.equal(readFileSync(extra, "utf8"), "local data\n");
});

test(
  "keeps untracked sockets",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = fixture(t);
    const checkout = await inspectCheckout(f.target);
    const socket = join(f.target, "local.sock");
    const server = createServer();
    t.after(() => new Promise((resolve) => server.close(resolve)));
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socket, resolve);
    });
    await assertKept(f.source, checkout, /untracked/);
    assert.ok(existsSync(socket));
  },
);

for (const flag of ["assume-unchanged", "skip-worktree"]) {
  test(`refuses index entries marked ${flag}`, async (t) => {
    const f = fixture(t);
    const checkout = await inspectCheckout(f.target);
    git(f.target, "update-index", `--${flag}`, "same.txt");
    writeFileSync(join(f.target, "same.txt"), "hidden modification\n");
    assert.equal(git(f.target, "status", "--porcelain"), "");
    await assertKept(f.source, checkout, /skip-worktree or assume-unchanged/);
  });
}

test("refuses a clean checkout containing an uninitialized submodule", async (t) => {
  const f = fixture(t);
  const commit = git(f.source, "rev-parse", "HEAD");
  mkdirSync(join(f.target, "vendor"));
  git(
    f.target,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${commit},vendor`,
  );
  git(f.target, "commit", "-m", "add submodule gitlink");
  const checkout = await inspectCheckout(f.target);
  assert.equal(git(f.target, "status", "--porcelain"), "");
  await assertKept(f.source, checkout, /submodules/);
});

test("refuses an in-progress Git operation with no working tree changes", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  writeFileSync(
    join(checkout.gitDir, "CHERRY_PICK_HEAD"),
    `${git(f.target, "rev-parse", "HEAD")}\n`,
  );
  assert.equal(git(f.target, "status", "--porcelain"), "");
  await assertKept(f.source, checkout, /Finish or resolve the Git operation/);
});

test("refuses detached HEAD reachable from a tag but not a local branch", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  git(f.target, "switch", "--detach", "HEAD");
  git(f.target, "commit", "--allow-empty", "-m", "detached commit");
  git(f.target, "tag", "review-tag");
  git(f.target, "reflog", "expire", "--expire=now", "HEAD");
  assert.equal(git(f.target, "reflog", "show", "HEAD"), "");
  await assertKept(f.source, checkout, /not reachable from a local branch/);
});

test("keeps commits only recorded in the worktree HEAD reflog", async (t) => {
  const f = fixture(t);
  git(f.target, "switch", "--detach", "HEAD");
  git(f.target, "commit", "--allow-empty", "-m", "detached commit");
  const detached = git(f.target, "rev-parse", "HEAD");
  git(f.target, "switch", "feature");

  await assertKept(
    f.source,
    await inspectCheckout(f.target),
    new RegExp(detached),
  );
});

test("removes a clean detached ancestor of a local branch", async (t) => {
  const f = fixture(t);
  git(f.review, "commit", "--allow-empty", "-m", "detached commit");
  const checkout = await inspectCheckout(f.review);
  const detachedCommit = git(f.review, "rev-parse", "HEAD");
  git(f.review, "switch", "-c", "anchor");
  git(f.review, "commit", "--allow-empty", "-m", "descendant");
  git(f.review, "switch", "--detach", detachedCommit);
  const refs = git(f.source, "show-ref", "--heads");

  await removeWorktree(f.source, checkout);

  assert.equal(existsSync(f.review), false);
  assert.equal(git(f.source, "show-ref", "--heads"), refs);
});

test("refuses Git environment overrides that can redirect checkout inspection", async (t) => {
  const f = fixture(t);
  const checkout = await inspectCheckout(f.target);
  const previous = process.env.GIT_INDEX_FILE;
  process.env.GIT_INDEX_FILE = join(f.dir, "other-index");
  try {
    await assert.rejects(
      removeWorktree(f.source, checkout),
      /Unset Git overrides \(GIT_INDEX_FILE\)/,
    );
  } finally {
    if (previous === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = previous;
  }
  assert.equal((await inspectCheckout(f.target)).identity, checkout.identity);
});
