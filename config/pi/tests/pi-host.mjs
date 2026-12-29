import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { resolveSubagentsRoot } from "../../../tests/support/pi-subagents-import.mjs";

export function subagentsPackage(host) {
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
  const manifest = JSON.parse(
    readFileSync(resolve(root, "package.json"), "utf8"),
  );
  const [extension] = manifest.pi?.extensions ?? [];
  if (!extension) return;
  const entry = resolve(root, extension);
  if (existsSync(entry)) return { root, entry };
}

export function piPackageRoot(cliRealPath) {
  const directory = dirname(cliRealPath);
  return resolve(directory, basename(directory) === "bundle" ? "../.." : "..");
}
