import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

export function runGit(cwd, args, { input, signal, env, timeout = 15_000 }) {
  const running = execute("git", args, {
    cwd,
    signal,
    env,
    timeout,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  if (input === undefined) return running;
  const inputWritten = new Promise((resolve, reject) => {
    const stdin = running.child.stdin;
    stdin.once("error", reject);
    stdin.end(input, (error) => (error ? reject(error) : resolve()));
  });
  return Promise.all([running, inputWritten]).then(([result]) => result);
}
