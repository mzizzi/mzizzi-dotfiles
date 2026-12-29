import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { resolveSubagentsRoot } from "../../../tests/support/pi-subagents-import.mjs";

export function subagentsEntry(host) {
  if (!host) return;
  const cwd = process.cwd();
  const agentDir = host.getAgentDir();
  const packages = new host.DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager: host.SettingsManager.create(cwd, agentDir),
  });
  let root;
  try {
    root = resolveSubagentsRoot(packages);
  } catch (error) {
    if (error.message.startsWith("Install pi-subagents")) return;
    throw error;
  }
  const entry = resolve(root, "index.ts");
  if (existsSync(entry)) return entry;
}

export function piPackageRoot(cliRealPath) {
  const directory = dirname(cliRealPath);
  return resolve(directory, basename(directory) === "bundle" ? "../.." : "..");
}
