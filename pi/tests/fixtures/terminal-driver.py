import json
import os
from pathlib import Path
import signal
import sys
import time

from terminal_pty import read_terminal, terminal_process


def read_events(path: Path) -> list[dict]:
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        return []
    # Another process may still be appending the last line.
    return [json.loads(line) for line in data.rpartition(b"\n")[0].splitlines()]


config_path = Path(sys.argv[1])
config = json.loads(config_path.read_text())
env = dict(
    os.environ,
    TERM="xterm-256color",
    PI_CODING_AGENT_DIR=config["agentDir"],
    PI_WORKTREE_TERMINAL_CONFIG=str(config_path),
    PI_OFFLINE="1",
    PI_TELEMETRY="0",
    PI_SUBAGENTS_PI_CODING_AGENT_PACKAGE_ROOT=config["hostRoot"],
)
for key in (
    "PI_SUBAGENT_CHILD",
    "PI_SUBAGENT_PARENT_SESSION",
    "PI_SUBAGENT_RUNNER_PID",
    "PI_ASYNC_NATIVE_RUNNER",
):
    env.pop(key, None)

events_path = Path(config["events"])
seen = 0
injected = False
output = bytearray()
try:
    with terminal_process(
        config["command"], cwd=config["source"], env=env, grace_period=3
    ) as (process, master):
        deadline = time.monotonic() + 20
        while process.poll() is None and time.monotonic() < deadline:
            output.extend(read_terminal(master, 0.02) or b"")
            events = read_events(events_path)
            new_events = events[seen:]
            if any(event["type"] == "prompt" for event in new_events):
                break
            if not injected and any(
                event["type"] == "late-guard" for event in new_events
            ):
                os.write(master, b"CANCEL_TERMINAL_INPUT\r")
                injected = True
            seen = len(events)
        deadline_exceeded = time.monotonic() >= deadline
        while chunk := read_terminal(master, 0):
            output.extend(chunk)
finally:
    # Detached children do not receive the parent's process-group signal.
    for event in read_events(events_path):
        if (
            event.get("type") != "start"
            or not event.get("child")
            or not event.get("pid")
        ):
            continue
        pid = event["pid"]
        try:
            child_env = Path(f"/proc/{pid}/environ").read_bytes().split(b"\0")
            marker = f"PI_WORKTREE_TERMINAL_CONFIG={config_path}".encode()
            if marker in child_env:
                os.kill(pid, signal.SIGTERM)
        except (FileNotFoundError, ProcessLookupError):
            pass
    Path(config["terminalOutput"]).write_bytes(output)
print(
    json.dumps(
        {
            "exitCode": process.returncode,
            "injected": injected,
            "deadlineExceeded": deadline_exceeded,
        }
    )
)
