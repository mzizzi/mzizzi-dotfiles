# AI resource renderer

Renders shared skills and agents into Claude plugins and Pi packages, or a consumer repo's own project skills. Needs Python >=3.11. See `python ai-renderer/render_ai.py --help` for options.

## Dotfiles packages

After editing `ai/`, run from the dotfiles root, then review and stage the source and output together:

```bash
python -m pip install -r ai-renderer/requirements.txt
python ai-renderer/render_ai.py --layout package --input ai --output ai-rendered/claude --target claude
python ai-renderer/render_ai.py --layout package --input ai --output ai-rendered/pi --target pi
```

- **Sources:** `ai/<namespace>/skills/<name>/SKILL.md.j2` and `ai/<namespace>/agents/<name>.md.j2`. `_templates/` directories hold shared fragments and are not rendered.
- **References:** use `Skill("name")` and `Agent("name")` to get the name each harness uses.
- **Per-target settings:** put them in `claude` and `pi` frontmatter blocks. Set a block to `false` to skip that target.
- **Models:** set in `ai/models.json`.

## Native project skills

In the consumer's `.pre-commit-config.yaml`, pin a full dotfiles commit SHA and add one hook per target:

```yaml
repos:
  - repo: https://github.com/mzizzi/mzizzi-dotfiles.git
    rev: "<sha>"
    hooks:
      - id: render-ai-check
        args: [--input, ai/project/skills, --output, .claude/skills, --target, claude]
      - id: render-ai-check
        args: [--input, ai/project/skills, --output, .pi/skills, --target, pi]
```

The hook only checks. To render, run this from the consumer root with the same SHA, once per target:

```bash
uvx --from 'git+https://github.com/mzizzi/mzizzi-dotfiles.git@<sha>' render-ai --input ai/project/skills --output .claude/skills --target claude
```

Rendering replaces the whole output tree, including untracked files, so keep hand-written files out of it. Pin both output trees to LF in the consumer's `.gitattributes`, for example `.claude/skills/** text=auto eol=lf`.

## Commit and push checks

The commit hook fails if `ai-rendered/` is stale or related files are not staged. Fix the source and render again; never edit or format the output. The hooks are local and can be bypassed, and nothing checks this on the server.

### Output Markdown policy

Prettier and markdownlint check all rendered Markdown except the two vendored `adversarial-review.md` prompts.

## Tests

The loader checks need Claude, Pi and `pi-subagents`. They make no model requests.

```bash
python -m unittest discover -s ai-renderer/tests
node ai-renderer/tests/check_ai_loaders.mjs
node ai-renderer/tests/check_project_loaders.mjs
node ai-rendered/claude/plugins/mzizzi/skills/adversarial-review/scripts/tests/test_run_review.mjs
node ai-rendered/pi/packages/mzizzi/skills/adversarial-review/scripts/tests/test_run_review.mjs
```
