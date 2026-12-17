import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { contextWindow } from "./fixtures/scripted-response.mjs";

let skip =
  spawnSync("which", ["pi"]).status !== 0 && "Install Pi to run CLI tests";
try {
  import.meta.resolve("ajv/dist/2020.js");
  import.meta.resolve("ajv-formats");
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  skip = "Install the root dependencies for Ajv";
}

const cliTest = (name, fn) => test(name, { skip }, fn);

const schema = {
  type: "object",
  properties: {
    count: { type: "integer", minimum: 1 },
    tags: { type: "array", items: { type: "string", minLength: 2 } },
    note: { type: ["string", "null"] },
  },
  required: ["count", "tags"],
  additionalProperties: false,
};
const payload = { count: 2, tags: ["αβ", "cd"], note: null };
const call = (args, id = "submit") => ({
  type: "toolCall",
  name: "structured_output",
  id,
  arguments: args,
});
const submit = (args) => ({ content: [call(args)] });
const list = { type: "toolCall", id: "list", name: "ls", arguments: {} };

function run(t, turns, options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-output-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const agentDir = join(cwd, ".pi", "agent");
  const extensions = join(agentDir, "extensions");
  mkdirSync(extensions, { recursive: true });
  const installed = join(extensions, "structured-output.js");
  symlinkSync(resolve("config/pi/extensions/structured-output.js"), installed);
  const schemaPath = options.schemaPath ?? "schema.json";
  const outputPath = options.outputPath ?? "out.json";
  const output = resolve(cwd, outputPath);
  const log = join(cwd, "requests.jsonl");
  const flags = [];
  if (!options.discover) {
    flags.push(
      "--no-extensions",
      "--extension",
      installed,
      "--tools",
      options.tools ?? "read,grep,find,ls,structured_output",
    );
  }
  if (options.schemaPath !== null) {
    writeFileSync(
      resolve(cwd, schemaPath),
      options.source ?? JSON.stringify(options.schema ?? schema),
    );
    flags.push("--structured-output-schema", schemaPath);
  }
  if (options.outputPath !== null) {
    if (options.exists) writeFileSync(output, "original");
    flags.push("--structured-output-file", outputPath);
  }
  if (options.compaction) {
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ compaction: options.compaction }),
    );
  }
  const result = spawnSync(
    "pi",
    [
      ...(options.json ? ["--mode", "json"] : ["-p"]),
      "--offline",
      "--no-session",
      "--no-context-files",
      ...flags,
      "--extension",
      resolve("config/pi/tests/fixtures/structured-output-provider.js"),
      "--model",
      "output-fixture/local",
      "Submit the result.",
    ],
    {
      cwd,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        HOME: cwd,
        TMPDIR: cwd,
        PATH: process.env.PATH,
        PI_TELEMETRY: "0",
        FIXTURE_TURNS: JSON.stringify(turns),
      },
    },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  return {
    ...result,
    output: existsSync(output) ? readFileSync(output, "utf8") : undefined,
    requests: existsSync(log)
      ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse)
      : [],
  };
}

cliTest("discovery without flags leaves an ordinary print run alone", (t) => {
  const turns = [{ content: [{ type: "text", text: "Ordinary answer." }] }];
  const result = run(t, turns, {
    discover: true,
    schemaPath: null,
    outputPath: null,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trim(), "Ordinary answer.");
  assert.equal(result.output, undefined);
  assert.equal(result.requests.length, 1);
  const { registered, tools, systemPrompt } = result.requests[0];
  assert.ok(!registered.includes("structured_output"));
  assert.ok(!tools.some((tool) => tool.name === "structured_output"));
  assert.doesNotMatch(systemPrompt, /structured_output/);
});

cliTest("discovery with both flags enables structured output", (t) => {
  const result = run(t, [submit(payload)], { discover: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.requests.length, 1);
  assert.match(result.requests[0].systemPrompt, /structured_output/);
  assert.deepEqual(JSON.parse(result.output), payload);
});

cliTest(
  "the isolated CLI submits exactly the declared arguments without a follow-up",
  (t) => {
    const result = run(t, [submit(payload)]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.output), payload);
    assert.equal(result.requests.length, 1);
    const { tools } = result.requests[0];
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      "find",
      "grep",
      "ls",
      "read",
      "structured_output",
    ]);
    assert.deepEqual(
      tools.find((tool) => tool.name === "structured_output").parameters,
      schema,
    );
  },
);

cliTest("a terminal submission cancels threshold compaction", (t) => {
  const compaction = {
    enabled: true,
    keepRecentTokens: 256,
    reserveTokens: 1024,
  };
  // Leave history to summarize (Pi estimates four characters per token),
  // then cross the compaction threshold only on the terminating turn.
  const text = "x".repeat(compaction.keepRecentTokens * 4 + 1);
  const turns = [
    { content: [{ type: "text", text }, list] },
    {
      ...submit(payload),
      inputTokens: contextWindow - compaction.reserveTokens + 1,
    },
  ];
  const result = run(t, turns, { json: true, compaction });
  assert.equal(result.status, 0, result.stderr);
  const events = result.stdout.trim().split("\n").map(JSON.parse);
  assert.deepEqual(
    events.filter((event) => event.type.startsWith("compaction_")),
    [
      { type: "compaction_start", reason: "threshold" },
      {
        type: "compaction_end",
        reason: "threshold",
        aborted: true,
        willRetry: false,
      },
    ],
  );
  assert.equal(result.requests.length, turns.length);
  assert.deepEqual(JSON.parse(result.output), payload);
});

cliTest(
  "invalid, coerced and batched calls allow correction, not publication",
  (t) => {
    const turns = [
      submit({ ...payload, count: 0 }),
      submit({ ...payload, count: Number.MAX_SAFE_INTEGER + 1 }),
      submit({ ...payload, tags: ["x"] }),
      submit({ ...payload, count: "2" }),
      submit({ ...payload, tags: "text" }),
      submit({ ...payload, path: "elsewhere.json" }),
      { content: [call(payload), call(payload, "second")] },
      { content: [call(payload), list] },
      submit(payload),
    ];
    const result = run(t, turns);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests.length, turns.length);
    assert.deepEqual(JSON.parse(result.output), payload);
  },
);

cliTest("multipleOf 0.01 rejects 19.991 but accepts 19.99", (t) => {
  const schema = {
    type: "object",
    properties: { amount: { type: "number", multipleOf: 0.01 } },
  };
  const turns = [submit({ amount: 19.991 }), submit({ amount: 19.99 })];
  const result = run(t, turns, { schema });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.requests.length, 2);
  assert.deepEqual(JSON.parse(result.output), { amount: 19.99 });
});

cliTest(
  "a caller's local references and formats constrain a different result",
  (t) => {
    const schema = {
      type: "object",
      $defs: { address: { type: "string", format: "email" } },
      properties: { sender: { $ref: "#/$defs/address" } },
      required: ["sender"],
    };
    const message = { sender: "user@example.org", path: "data only" };
    const result = run(t, [submit({ sender: "invalid" }), submit(message)], {
      schema,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.requests.length, 2);
    assert.deepEqual(JSON.parse(result.output), message);
  },
);

cliTest("a JSON text answer is not a submission", (t) => {
  const result = run(t, [
    { content: [{ type: "text", text: JSON.stringify(payload) }] },
  ]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /structured_output: No valid submission/);
  assert.equal(result.requests.length, 1);
  assert.equal(result.output, undefined);
});

cliTest(
  "invalid arguments followed by prose leave no artifact and fail the CLI",
  (t) => {
    const result = run(t, [submit({ ...payload, count: 2.5 })]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /structured_output: No valid submission/);
    assert.equal(result.requests.length, 2);
    assert.equal(result.output, undefined);
  },
);

for (const [label, options, diagnostic = /structured_output:/] of [
  [
    "missing schema path",
    { discover: true, schemaPath: null },
    /--structured-output-schema requires a path/,
  ],
  [
    "missing output path",
    { discover: true, outputPath: null },
    /--structured-output-file requires a path/,
  ],
  ["missing output directory", { outputPath: "missing/out.json" }],
  ["malformed JSON", { source: "{" }],
  [
    "overflowing number",
    { source: '{"type":"object","properties":{"id":{"const":1e500}}}' },
    /structured_output: JSON numbers must be finite\./,
  ],
  [
    "unsafe integer constant",
    {
      source:
        '{"type":"object","properties":{"id":{"const":9007199254740993}}}',
    },
  ],
  ["async schema", { schema: { type: "object", $async: true } }],
  ["non-object schema", { schema: { type: "array" } }],
  [
    "bad nested constraint",
    { schema: { type: "object", properties: { x: { minimum: "1" } } } },
  ],
  ["unknown keyword", { schema: { type: "object", requird: ["x"] } }],
  ["excluded tool", { tools: "read" }],
  ["existing output", { exists: true }],
]) {
  cliTest(`rejects ${label} before the first request`, (t) => {
    const result = run(t, [submit(payload)], options);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, diagnostic);
    assert.equal(result.requests.length, 0);
    assert.equal(result.output, options.exists ? "original" : undefined);
  });
}

cliTest("an output created during the request is never overwritten", (t) => {
  const outputPath = "competing.json";
  const result = run(t, [{ ...submit(payload), raceWrite: outputPath }], {
    outputPath,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /structured_output: EEXIST/);
  assert.equal(result.requests.length, 1);
  assert.equal(result.output, "other writer");
});
