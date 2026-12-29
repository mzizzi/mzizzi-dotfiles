import { WORKTREE_NAME } from "./create.js";

const EXIT_ACTIONS = ["keep", "remove"];
const tools = {
  EnterWorktree: {
    operation: "enter",
    description:
      "Enter a registered worktree by path or create/reuse one by name at .claude/worktrees/<name>. New branches start at local HEAD as worktree-<name>. Pass exactly one of path or name. Call alone.",
    properties: {
      path: {
        type: "string",
        minLength: 1,
        maxLength: 4096,
        description: "Registered worktree root or exact original directory.",
      },
      name: { type: "string", pattern: WORKTREE_NAME.source },
    },
    required: [],
  },
  ExitWorktree: {
    operation: "exit",
    description:
      "Return to the original directory. Keep the checkout unless explicitly asked to remove it. Removal keeps branches and refuses unsafe checkouts. Call alone.",
    properties: { action: { type: "string", enum: EXIT_ACTIONS } },
    required: ["action"],
  },
};

export function checkArguments(operation, params) {
  if (
    operation === "enter" &&
    ((params.name === undefined) === (params.path === undefined) ||
      (params.path !== undefined && !params.path.trim()))
  )
    throw new Error("Pass either the path of a worktree or a worktree name.");
  if (operation === "exit" && !EXIT_ACTIONS.includes(params.action))
    throw new Error("Choose keep or remove.");
}

export function registerWorktreeTools(pi, schedule) {
  for (const [
    name,
    { operation, description, properties, required },
  ] of Object.entries(tools)) {
    pi.registerTool({
      name,
      label: name,
      description,
      executionMode: "sequential",
      exposure: "model-only",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties,
        required,
      },
      execute: (_id, params, signal, _onUpdate, ctx) =>
        schedule(operation, params, signal, ctx),
    });
  }
}

export function batchRefusal(event, manager) {
  if (event.parentToolCallId) {
    return Object.hasOwn(tools, event.toolName)
      ? "Nested worktree transitions are unsupported. Call the tool directly and alone."
      : null;
  }
  let entry = manager.getLeafEntry();
  while (
    entry &&
    !(entry.type === "message" && entry.message.role === "assistant")
  )
    entry = entry.parentId ? manager.getEntry(entry.parentId) : undefined;
  const calls =
    entry?.message.content.filter((part) => part.type === "toolCall") ?? [];
  if (!calls.some((call) => call.id === event.toolCallId))
    return Object.hasOwn(tools, event.toolName)
      ? "Cannot resolve this worktree call."
      : null;
  if (calls.length > 1 && calls.some((call) => Object.hasOwn(tools, call.name)))
    return "Call the worktree tool alone. This entire batch was skipped.";
  return null;
}
