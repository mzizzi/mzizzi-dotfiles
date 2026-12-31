import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import disableOpenAI from "../extensions/disable-openai.js";
import { createModelRuntime, hostTest } from "./runtime-harness.mjs";

hostTest("disables openai without changing the Codex catalog", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-provider-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runtime = await createModelRuntime(dir);
  t.after(() => runtime.dispose?.());
  const codex = runtime.getAllModels("openai-codex");
  assert.ok(codex.length);
  assert.ok(runtime.getAllModels("openai").length);

  disableOpenAI(runtime);

  assert.deepEqual(runtime.getAllModels("openai"), []);
  assert.deepEqual(runtime.getAllModels("openai-codex"), codex);
});
