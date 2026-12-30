# mzizzi-dotfiles

Personal Claude Code plugin marketplace and dotfiles. See [Pi package setup](config/pi/README.md#mzizzi-pi-package) for the rendered skills, agents, and Claude rules loader.

## Plugins

- `ai-rendered/claude/plugins/mzizzi` — planning and review workflow skills and the agent tiers. Rendered from `ai/mzizzi/` by `ai-renderer/`; edit the sources, not the output (see [AI resource sources](ai/README.md)). Published via `.claude-plugin/marketplace.json` for anyone installing it the normal way through a Claude Code marketplace.

## Windows setup

`scripts/windows/install.ps1` wires the local `claude` CLI to always load this repo's rendered `ai-rendered/claude/plugins/mzizzi` plugin straight from this checkout (via a PowerShell profile function), without installing it from a marketplace -- useful when iterating on the plugin's own skills. For a new machine, follow [the setup steps](scripts/windows/README.md).

Safe to re-run any time, including after moving or re-cloning the repo -- it self-heals the profile line instead of duplicating it. See the script itself for other options (including uninstalling).

## Markdown formatting

Prettier keeps each Markdown paragraph on one line, so turn on soft wrap in your editor. To keep line breaks inside a block, put `<!-- prettier-ignore -->` above it.

Set up the [pre-commit](https://pre-commit.com) hooks once per clone. They need Python >=3.11 and Node >=22:

```sh
python -m pip install --user pre-commit
python -m pre_commit install --install-hooks
```

## Rendered AI packages

Edit skills and agents in `ai/`, not `ai-rendered/`, then [render them](ai-renderer/README.md#dotfiles-packages).
