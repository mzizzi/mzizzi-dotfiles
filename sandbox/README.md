# Agent sandbox

`agent-lab/` is a Docker Sandboxes kit with Claude Code, Codex, deepagents-code (`dcode`), and Pi with custom extensions. Versions, resources, and the network allowlist are in `agent-lab/agent-lab.yaml`. `sbxenv.yaml` declares the sandbox built from it: the workspace clone, host mounts, and credential bindings. On Windows, Docker Desktop must run on its WSL 2 engine.

## Usage

On the host, from the repo root:

```powershell
sbx login                                       # once
sbx secret set openai --oauth                   # once: ChatGPT login for Codex, dcode, and Pi
sbx secret set anthropic --oauth                # once: Claude login for Claude Code
gh auth status                                  # GitHub login on the host; run gh auth login if needed
.\bin\sbx.ps1                                   # create (network open) if missing, attach; or bin/sbx.sh
.\bin\idea.ps1                                  # open the workspace in IntelliJ; or bin/idea.sh
sbx env exec -it sandbox -- bash                # second shell
.\sandbox\agent-lab\bin\network-restrict.ps1    # limit outbound to the kit allowlist
.\sandbox\agent-lab\bin\network-open.ps1        # allow all outbound again
git fetch sandbox-agent-lab                     # get committed work out
sbx stop agent-lab
sbx env rm sandbox                              # discards the clone; fetch first
```

Inside the sandbox:

```bash
claude                                          # aliased to load the rendered mzizzi plugin
codex
dcode
pi
gh api user --jq .login                         # verify GitHub proxy authentication
```

The clone starts from the committed ref; uncommitted files are readable at `/run/sandbox/source`. SimRacing is also cloned into `~/code/SimRacing`. Both clones go away with `sbx env rm`. SimRacing has no `sandbox-*` remote on the host, so push its work to GitHub. Shell history, agent sessions, and the IntelliJ backend cache are kept on the host in `%USERPROFILE%\.sandbox-state\agent-lab`.

**Logins:** the agents and `gh` use the host's logins through Docker's credential proxy, and the sandbox only sees placeholder tokens. Don't log in inside the sandbox. To refresh GitHub, run `gh auth login` on the host, then `sbx secret set github --sandbox agent-lab --command 'gh auth token'`.

**IntelliJ:** run `sbx setup ssh` once on the host, which also needs `python` on `PATH`. Then use `bin\idea.ps1`, or restart IntelliJ and open the recent project from its Remote Development welcome screen. The IntelliJ client needs no inbound firewall access; if Windows asks, block it.

**Pi:** setup runs on every start. After adding an extension, run `bash sandbox/agent-lab/bin/setup-pi.sh`, then `/reload`. See [Pi extensions](../config/pi/README.md).

**macOS:** not supported yet. `sbxenv.yaml` has Windows paths and a PowerShell hook.

## Tests

```bash
node --test sandbox/agent-lab/tests/*.test.mjs
python -m unittest discover -s sandbox/agent-lab/tests
```

## Traps

- The kit and `sbxenv.yaml` apply only at creation, so recreate the sandbox after editing either: `sbx env rm sandbox`, then `sbx env run sandbox`. The kit is read from the host directory, so uncommitted kit edits apply. To check that an edit builds without recreating, run `docker buildx build -f sandbox/agent-lab/agent-lab.yaml -t agent-lab:dev sandbox/agent-lab`.
- dcode loads the kit's MCP servers only inside a git repo such as the workspace. Elsewhere it treats the current directory as the project and skips them until you approve them.
- Keep the OpenAI credential declared before Anthropic in `agent-lab.yaml`. `sbx` treats the first as the primary OAuth service, and swapping them makes Codex and dcode fail with 401.
- `pi -p` reads stdin until EOF, and `sbx exec` leaves stdin open, so a scripted `sbx exec ... pi -p` hangs. Pass `</dev/null`.
- `codex login status` reports "Not logged in" even though Codex works. The kit sends Codex through the proxy with a placeholder token, so Codex has no saved login of its own. Test with a real request, e.g. `codex exec "reply with just: ok"`.
- Keep extra host mounts outside the repo path. The clone overwrites a mount inside it, and `sbx` has deleted host files in one.
