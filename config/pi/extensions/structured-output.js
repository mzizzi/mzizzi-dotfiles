import {
  accessSync,
  constants,
  linkSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";

const SCHEMA_FLAG = "structured-output-schema";
const FILE_FLAG = "structured-output-file";
const TOOL_NAME = "structured_output";

function requirePath(name, path) {
  if (typeof path !== "string" || !path.trim())
    throw new Error(`--${name} requires a path.`);
}

// JSON.parse can overflow to Infinity or silently round large integers.
function checkNumber(_key, value) {
  if (typeof value !== "number") return value;
  if (!Number.isFinite(value)) throw new Error("JSON numbers must be finite.");
  if (Number.isInteger(value) && !Number.isSafeInteger(value))
    throw new Error("Unsafe JSON integer. Use strings for large identifiers.");
  return value;
}

async function loadToolSchema(schemaPath) {
  const parameters = JSON.parse(readFileSync(schemaPath, "utf8"), checkNumber);
  if (parameters?.type !== "object")
    throw new Error('The tool schema must have top-level type "object".');
  const { default: Ajv2020 } = await import("ajv/dist/2020.js");
  const { default: addFormats } = await import("ajv-formats");
  const ajv = new Ajv2020({
    // Allow floating-point error in the quotient (e.g. 19.99 / 0.01).
    multipleOfPrecision: 8,
    ownProperties: true,
    strictTypes: false,
    strictTuples: false,
  });
  addFormats(ajv);
  const validate = ajv.compile(parameters);
  if (validate.$async) throw new Error("Async schemas are not supported.");
  return {
    parameters,
    check(payload) {
      if (!validate(payload)) throw new Error(ajv.errorsText(validate.errors));
    },
  };
}

// Pi coerces params and only terminates if every call in the batch terminates.
function originalSubmission(id, session) {
  const message = session.getLeafEntry()?.message;
  const calls =
    message?.role === "assistant"
      ? message.content.filter((part) => part.type === "toolCall")
      : [];
  if (calls.length !== 1 || calls[0].id !== id)
    throw new Error(`Call ${TOOL_NAME} alone.`);
  return calls[0].arguments;
}

function terminalResult(text, isError = false) {
  return {
    content: [{ type: "text", text }],
    details: undefined,
    isError,
    terminate: true,
  };
}

function prepareOutputFile(file) {
  if (file.endsWith(sep)) throw new Error(`Expected an output file: ${file}`);
  if (lstatSync(file, { throwIfNoEntry: false }))
    throw new Error(`Output already exists: ${file}`);
  const parent = dirname(file);
  accessSync(parent, constants.W_OK | constants.X_OK);

  return function publish(json) {
    const dir = mkdtempSync(join(parent, ".structured-output-"));
    try {
      const temp = join(dir, "output.json");
      writeFileSync(temp, json, { mode: 0o600 });
      // A hard link publishes only a complete file and cannot replace a racing writer.
      linkSync(temp, file);
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch (error) {
        console.warn(`${TOOL_NAME}: Could not remove ${dir}: ${error.message}`);
      }
    }
  };
}

/** @param {import("@earendil-works/pi-coding-agent").ExtensionAPI} pi */
export default function structuredOutput(pi) {
  pi.registerFlag(SCHEMA_FLAG, {
    type: "string",
    description: `JSON Schema file for ${TOOL_NAME} arguments (draft 2020-12, object root)`,
  });
  pi.registerFlag(FILE_FLAG, {
    type: "string",
    description: `New JSON file for the final ${TOOL_NAME} arguments`,
  });

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "print" && ctx.mode !== "json") return;
    const schemaPath = pi.getFlag(SCHEMA_FLAG);
    const outputPath = pi.getFlag(FILE_FLAG);
    if (schemaPath === undefined && outputPath === undefined) return;

    let done = false;
    function fail(reason) {
      done = true;
      console.error(`${TOOL_NAME}: ${reason}`);
      process.exitCode = 1;
    }
    // Pi logs extension errors and continues. Don't send a prompt on startup failure.
    pi.on("input", () => (done ? { action: "handled" } : undefined));
    // A terminating tool batch can still trigger a separate summary request.
    pi.on("session_before_compact", () =>
      done ? { cancel: true } : undefined,
    );
    pi.on("session_shutdown", () => {
      if (!done) fail("No valid submission received.");
    });

    try {
      requirePath(SCHEMA_FLAG, schemaPath);
      requirePath(FILE_FLAG, outputPath);
      const publish = prepareOutputFile(outputPath);
      const { parameters, check } = await loadToolSchema(schemaPath);
      pi.registerTool({
        name: TOOL_NAME,
        label: "Structured output",
        description:
          "Submit the final answer as the tool arguments. Call alone, after all other tools.",
        promptGuidelines: [
          `Finish by calling ${TOOL_NAME} alone. Prose and JSON code blocks do not submit an answer.`,
        ],
        exposure: "model-only",
        parameters,
        async execute(id, _params, signal, _update, ctx) {
          signal?.throwIfAborted();
          const payload = originalSubmission(id, ctx.sessionManager);
          check(payload);
          const json = JSON.stringify(payload, checkNumber);
          try {
            publish(json);
            done = true;
          } catch (error) {
            fail(error.message);
            return terminalResult("Could not save output.", true);
          }
          return terminalResult("Saved structured output.");
        },
      });
      if (!pi.getActiveTools().includes(TOOL_NAME))
        throw new Error(`Include ${TOOL_NAME} in the tool allowlist.`);
    } catch (error) {
      fail(error.message);
    }
  });
}
