import { basename, dirname, isAbsolute } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

const quotaKey = "codex-usage";
const mcpKey = "mcp";
const separator = " · ";
const separatorWidth = visibleWidth(separator);
const ellipsis = "…";
const compactTokens = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function sanitizeText(text) {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, "?");
}

async function repositoryName(pi, cwd) {
  const { code, stdout } = await pi.exec(
    "git",
    ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
    { cwd, timeout: 1000 },
  );
  const paths = stdout.split("\n");
  const [root, commonDir, end] = paths;
  if (
    code === 0 && paths.length === 3 && end === "" &&
    isAbsolute(root) && isAbsolute(commonDir)
  ) {
    const repo = basename(commonDir) === ".git" ? dirname(commonDir) : root;
    return basename(repo) || repo;
  }
  return basename(cwd) || cwd;
}

function formatTokens(tokens) {
  return Number.isFinite(tokens) && tokens >= 0 ? compactTokens.format(tokens) : "?";
}

function formatContext(model, usage) {
  const id = sanitizeText(model?.id || "?");
  const limit = usage?.contextWindow ?? model?.contextWindow;
  const limitText = limit > 0 ? formatTokens(limit) : "?";
  return `${id}${separator}ctx ${formatTokens(usage?.tokens)}/${limitText}`;
}

function renderRow(text, suffix, width) {
  if (!suffix) return truncateToWidth(text, width, ellipsis);

  const textWidth = width - visibleWidth(suffix) - separatorWidth;
  if (textWidth <= 0) return truncateToWidth(suffix, width, "");
  return truncateToWidth(text, textWidth, ellipsis) + separator + suffix;
}

function mcpTasks(status) {
  return status && stripVTControlCharacters(status).match(/\b[1-9]\d* MCP tasks?$/)?.[0];
}

function formatOtherStatuses(statuses) {
  return [...statuses]
    .filter(([key]) => key !== quotaKey && key !== mcpKey)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, text]) => text.replace(/[ \r\n\t]+/g, " ").trim())
    .filter(Boolean)
    .join(" ");
}

export default function (pi) {
  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;

    const name = sanitizeText(await repositoryName(pi, ctx.cwd));
    ctx.ui.setFooter((tui, _theme, footerData) => {
      const unsubscribe = footerData.onBranchChange(() => tui.requestRender());
      let contextRow;
      return {
        render(width) {
          if (width <= 0) return [];

          const model = ctx.model;
          const leafId = ctx.sessionManager.getLeafId();
          // Computing context usage scans the session.
          if (!contextRow || contextRow.model !== model || contextRow.leafId !== leafId) {
            contextRow = { model, leafId, text: formatContext(model, ctx.getContextUsage()) };
          }

          const statuses = footerData.getExtensionStatuses();
          const branch = footerData.getGitBranch();
          const location = branch ? `${name} (${sanitizeText(branch)})` : name;
          const rows = [
            renderRow(location, statuses.get(quotaKey), width),
            renderRow(contextRow.text, mcpTasks(statuses.get(mcpKey)), width),
          ];
          const other = formatOtherStatuses(statuses);
          if (other) rows.push(truncateToWidth(other, width, ellipsis));
          return rows;
        },
        invalidate() {},
        dispose: unsubscribe,
      };
    });
  });
}
