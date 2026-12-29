import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { piPackageRoot, subagentsEntry as findSubagents } from "./pi-host.mjs";
import { fixture } from "./worktree-fixture.mjs";

let cli;
let python;
if (process.platform === "linux") {
  try {
    cli = execFileSync("which", ["pi"], { encoding: "utf8" }).trim();
    python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  } catch {}
}

const subagentsEntry =
  cli &&
  findSubagents(
    await import(
      pathToFileURL(join(piPackageRoot(realpathSync(cli)), "dist/index.js"))
    ),
  );
const subagents = subagentsEntry && dirname(subagentsEntry);
for (const { name, race, childStart } of [
  { name: "enters and returns without confirmation" },
  { name: "retains late input without false completion", race: true },
  {
    name: "completes a native child/supervisor round trip after entry",
    childStart: "target",
  },
  {
    name: "takes a running native child across entry without confirmation",
    childStart: "source",
  },
]) {
  test(
    `real Linux terminal ${name}`,
    {
      skip:
        !cli || !python
          ? "Install Pi and Python 3 on Linux for PTY checks"
          : childStart && !subagentsEntry
            ? "Missing pi-subagents Git package in the Pi profile"
            : false,
      timeout: 30000,
    },
    (t) => {
      const f = fixture(t);
      const agentDir = join(f.dir, "agent");
      mkdirSync(agentDir);
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({
          packages: childStart ? [subagents] : [],
          lastChangelogVersion: "1.5.0",
          enableInstallTelemetry: false,
          cacheWarming: "off",
          compaction: { enabled: false },
          retry: { enabled: false },
        }),
      );
      if (childStart) {
        mkdirSync(join(agentDir, "extensions"));
        symlinkSync(
          fileURLToPath(new URL("./fixtures/worktree-cli.js", import.meta.url)),
          join(agentDir, "extensions/provider.js"),
        );
        symlinkSync(
          fileURLToPath(
            new URL("./fixtures/scripted-response.mjs", import.meta.url),
          ),
          join(agentDir, "extensions/scripted-response.mjs"),
        );
        mkdirSync(join(agentDir, "agents"));
        writeFileSync(
          join(agentDir, "agents/fixture-probe.md"),
          "---\nname: fixture-probe\ndescription: Local scripted child probe.\nmodel: terminal-fixture/local\nthinking: off\ntools: bash, contact_supervisor\n---\nRead the working directory and request the supervisor acknowledgement.\n",
        );
      }
      const config = {
        source: f.source,
        target: f.target,
        agentDir,
        race,
        childStart,
        transfer:
          childStart === "source"
            ? {
                childReady: join(f.dir, "child-ready"),
                parentEntered: join(f.dir, "parent-entered"),
              }
            : undefined,
        hostRoot: piPackageRoot(realpathSync(cli)),
        events: join(f.dir, "terminal-events.jsonl"),
        terminalOutput: join(f.dir, "terminal-output.log"),
        command: [
          cli,
          "--no-extensions",
          "-e",
          fileURLToPath(
            new URL("../extensions/worktree/index.js", import.meta.url),
          ),
          "-e",
          fileURLToPath(new URL("./fixtures/worktree-cli.js", import.meta.url)),
          ...(childStart ? ["-e", subagentsEntry] : []),
          "--no-skills",
          "--no-prompt-templates",
          "--no-context-files",
          "--no-mcp",
          "--approve",
          "--model",
          "terminal-fixture/local",
          "--tui-mode",
          "regular",
          "--session-dir",
          join(f.dir, "sessions"),
          "fixture",
        ],
      };
      const configPath = join(f.dir, "terminal-config.json");
      writeFileSync(configPath, JSON.stringify(config));
      const result = spawnSync(
        python,
        [
          "-B",
          fileURLToPath(
            new URL("./fixtures/terminal-driver.py", import.meta.url),
          ),
          configPath,
        ],
        {
          encoding: "utf8",
          timeout: 25000,
        },
      );
      const terminal = existsSync(config.terminalOutput)
        ? readFileSync(config.terminalOutput, "utf8").slice(-4000)
        : "";
      assert.equal(
        result.status,
        0,
        [result.stderr, result.error?.message, terminal]
          .filter(Boolean)
          .join("\n"),
      );
      const receipt = JSON.parse(result.stdout);
      const events = existsSync(config.events)
        ? readFileSync(config.events, "utf8").trim().split("\n").map(JSON.parse)
        : [];
      assert.deepEqual(
        events.filter((event) => event.type === "prompt"),
        [],
        "The fixture must not encounter a blocking prompt",
      );
      assert.equal(receipt.deadlineExceeded, false, terminal);
      assert.equal(receipt.exitCode, 0, terminal);
      const completions = events.filter(
        (event) =>
          event.type === "custom" &&
          event.customType === "mzizzi-worktree-completed",
      );
      if (race) {
        assert.equal(receipt.injected, true, terminal);
        assert.ok(
          events.some(
            (event) =>
              event.type === "input" && event.text === "CANCEL_TERMINAL_INPUT",
          ),
        );
        assert.equal(completions.length, 0, JSON.stringify(events));
      } else {
        assert.deepEqual(
          events
            .filter((event) => event.type === "start" && !event.child)
            .map((event) => event.cwd),
          [f.source, f.target, f.source],
        );
        assert.deepEqual(
          completions.map(({ cwd, content }) => [cwd, content]),
          [
            [f.target, `Entered worktree: ${f.target}`],
            [f.source, `Returned to: ${f.source}`],
          ],
          JSON.stringify(events),
        );
        if (childStart) {
          const childCwd = f[childStart];
          assert.deepEqual(
            events
              .filter((event) => event.type === "start" && event.child)
              .map((event) => event.cwd),
            [childCwd],
          );
          const entryIndex = events.indexOf(completions[0]);
          const inWorktree = events.slice(
            entryIndex + 1,
            events.indexOf(completions[1]),
          );
          const pwdEvents =
            childStart === "source" ? events.slice(0, entryIndex) : inWorktree;
          assert.ok(
            pwdEvents.some(
              (event) =>
                event.type === "tool" &&
                event.child &&
                event.name === "bash" &&
                !event.error &&
                event.text?.trim() === childCwd,
            ),
            "Child pwd did not match its launch directory",
          );
          assert.ok(
            inWorktree.some(
              (event) =>
                event.type === "tool" &&
                !event.child &&
                event.cwd === f.target &&
                event.name === "subagent_supervisor" &&
                !event.error,
            ),
            "Parent did not reply from the worktree",
          );
          assert.ok(
            inWorktree.some(
              (event) =>
                event.type === "tool" &&
                event.child &&
                event.cwd === childCwd &&
                event.name === "contact_supervisor" &&
                !event.error &&
                event.text?.includes("PARENT_ACK"),
            ),
            "Child did not receive the reply in its launch directory",
          );
          assert.ok(
            inWorktree.some(
              (event) =>
                event.type === "custom" &&
                event.cwd === f.target &&
                event.customType === "subagent-notify" &&
                event.content.includes(`CHILD_WORKTREE_COMPLETE ${childCwd}`),
            ),
            "Parent did not receive the completed child result in the worktree",
          );
        }
      }
    },
  );
}
