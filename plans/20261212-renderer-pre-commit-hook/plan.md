# Publish the AI renderer as a pre-commit hook

## Context

SimRacing needs one dotfiles commit to select both the authoring command and the check that runs at commit. Its local dotfiles checkout can advance independently. Project mode already renders one native skill tree per invocation, but only dotfiles can check the Git index. Python imports also leave cache directories that the renderer treats as source or drift.

Scope: `mzizzi-dotfiles` only. Keep SimRacing changes and skill migration separate. Use the existing dotfiles test fixtures. Keep the local commit and push policies unchanged.

## Design

Use the existing `render_ai` module, two CLI entry points and one render pipeline. Keep `build_targets` responsible for ownership, validation, comparison and publication. No new configuration format. A consumer supplies one input, one output and one target per invocation.

- The source script retains its script-relative package defaults. The installed `render-ai` command requires explicit paths and target. It must never infer a checkout from `site-packages`.
- `--check-staged` first checks the selected paths against the caller's Git index. Only on success does it compare the worktree with expected output. It never writes, stages or repairs files. This reuses the current Git checks rather than rendering an index snapshot.
- Ignore `__pycache__` directories as disposable, not as authored assets. A render replaces the owned tree and can remove caches. A missing skill entrypoint is an error: a script-only sibling can disappear from both expected and actual output while comparison still passes.

## Implementation

### Implementation Phase 1 — Make the resource inventory explicit

In `ai-renderer/render_ai.py`, share the directory rule across both layouts and source/output scans:

```python
def scan_tree(root: Path, label: str) -> Iterator[tuple[Path, int]]: ...
def discover(source: Path, paths: Mapping[Path, int], layout: Layout) -> list[ResourceSource]: ...
```

Import `Iterator` from `collections.abc`. In `scan_tree`, retain redirect checks on directory entries. Skip real `__pycache__` directories before recursion and emission, without inspecting contents. Use the filtered inventory for `check_owned`'s nonempty test and actual files. A cache alone must not require a marker. Any other content still needs the correct marker. Keep linked output and overlap checks. Prevent explicit Jinja includes from reading ignored paths through `FileSystemLoader` independently of the scan.

For project layout, take the unique top-level directory names from files below the source root in the filtered inventory. Exclude `_templates/` and call `skill_source(directory)` for each remaining directory in sorted order. Empty directories and cache-only remnants of deleted skills do not count. Keep root files outside the catalog, allow includes from shared fragments, and keep nested resources under their owning skill. Preserve the distinction between no sources and all skills excluded for a target. No new script-only resource type.

Extend `ai-renderer/tests/test_project_skills.py`: mix a valid skill with a script-only sibling, require a path-specific error and unchanged output. Split `test_all_excluded_clears_output_but_empty_input_is_rejected`: remove whole bundles for empty input and use a complete excluded bundle for marker-only output. Cover shared fragments, deletion with nested cache residue, arbitrary cache contents, cache-only output, an unowned file beside a cache and explicit cache includes. Reuse the existing drift test. Use `test_render_ai.py` for package coverage.

### Implementation Phase 2 — Check the selected trees against Git

In `ai-renderer/render_ai.py`, split CLI dispatch from Git scope selection. Keep existing `main(argv)` callers working. Example boundaries:

```python
def project_scope(source: Path, output: Path) -> tuple[Path, tuple[str, str]]: ...
def check_git_state(repo_root: Path, paths: Sequence[str]) -> list[str]: ...
def installed_main() -> int: ...
def main(argv: Sequence[str] | None = None, *, installed: bool = False) -> int: ...
```

1. Have `installed_main` call `main(installed=True)`. Accept the complete `--input`, `--output`, `--target` set with `--check-staged` for project layout. Reject incomplete sets, staged package layout with explicit arguments, and `--check` plus `--check-staged` as usage errors. Keep source-script `--check-staged` alone on `DOTFILES_STAGED_CHECK_PATHS`. Preserve ordinary explicit render and `--check` behavior.
2. For staged project mode, find the worktree root with `git rev-parse --show-toplevel` from the caller's directory. Resolve relative arguments from that directory. Require both trees inside the checkout. Reject roots at or below `.git` or `__pycache__` within it: Git can miss their entire contents. Reject redirected paths before normalization can hide them. Use literal, root-relative Git pathspecs with forward slashes, including for absent output. Use the same trees for Git and `build_targets`.
3. Pass the scope to all three Git queries in `check_git_state`. Preserve NUL parsing, file modes, flag checks, partial staging checks and rejection of untracked files including ignored resources. Skip untracked paths only for an exact `__pycache__` directory component below a selected root. A standalone `.pyc` still fails. Keep tracked index checks. Do not use `--exclude-standard`.
4. Route success to `build_targets(..., layout=Layout.PROJECT, check=True)` for the selected target or `build(..., check=True)` for dotfiles. Keep failure before rendering on Git errors. Report the affected paths and a consumer-appropriate repair command. Return 0 for success, 1 for drift or operational failure, 2 for usage errors.

Update `ai-renderer/tests/test_check_staged.py` using the existing `GitFixture`. Replace the blanket mixed-argument rejection with the new matrix. Exercise `ai/example/skills` and a project output in the fixture. Cover a clean index, partial staging, missing output, an untracked output that matches expected bytes, unrelated changes, caches versus other ignored files, literal paths, outside paths, matching untracked output under each reserved ancestor, and unchanged index and output. Retain the script-root test. Exercise installed parsing without installing anything.

### Implementation Phase 3 — Publish the command and hook metadata

1. Add root `pyproject.toml` with a setuptools build backend, distribution `mzizzi-render-ai`, static version `0.1.0`, Python `>=3.11`, and `[project.scripts]` mapping `render-ai` to `render_ai:installed_main`. Explicitly map the single module `render_ai` from `ai-renderer/`. Read dynamic dependencies from `ai-renderer/requirements.txt` so the wheel and source use the same Jinja2 and PyYAML pins. Keep the local dotfiles hook on the working source script.
2. Publish `render-ai-check` in the [hook manifest](../../.pre-commit-hooks.yaml). Run the installed staged check at commit, even for deletion-only commits. Pass consumer arguments instead of filenames. Reject missing arguments rather than selecting the installed module's parent.
3. Keep the local staged path list unchanged: the source hook does not consume the distribution metadata. Run `pre-commit validate-manifest .pre-commit-hooks.yaml` and the renderer suite with `python -m unittest discover -s ai-renderer/tests`. Before publication, build the wheel with the available build tools. Check the wheel contains `render_ai.py`, the pinned dependencies and the console entry point. From a temporary directory outside the source tree, load the entry point from the unpacked wheel with `importlib.metadata` and the existing renderer dependencies. Check `--help` succeeds and missing arguments return 2. This local check needs no package installation or new repository.
4. Update `ai-renderer/README.md` with a consumer example: pin a full SHA in `rev`, supply one hook entry per target, and use `uvx --from git+https://github.com/mzizzi/mzizzi-dotfiles.git@<sha> render-ai` with the same explicit arguments for authoring. Distinguish read-only checks from replacement, explain cache and entrypoint rules, and keep the local source commands. No changes to generated skill packages are expected; check with `python ai-renderer/render_ai.py --check`.

## Follow-ups

- _None yet._
