import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import yaml

from renderer_test_support import RENDERER, REPO, snapshot_files
from render_ai import MARKER, RenderError, Target, build


class RendererTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repo = Path(self.temporary.name)
        shutil.copytree(REPO / "ai", self.repo / "ai")
        shutil.copytree(RENDERER / "tests/fixtures/source", self.repo / "ai", dirs_exist_ok=True)
        self.source = self.repo / "ai/mzizzi/skills/renderer-example"
        self.template = self.source / "SKILL.md.j2"

    def skill_output(self, target=Target.PI):
        if target == Target.PI:
            return self.repo / "ai-rendered/pi/packages/mzizzi/skills/renderer-example"
        return self.repo / "ai-rendered/claude/plugins/mzizzi/skills/renderer-example"

    def snapshot(self):
        return snapshot_files(self.repo / "ai-rendered", relative_to=self.repo)

    def test_both_targets_match_expected_skill_and_manifests(self):
        (self.repo / "ai/mzizzi/manifest.yaml").write_text(
            "claude:\n  description: Example.\n  dependencies:\n    - name: tool\n      marketplace: market\n"
        )
        build(self.repo)
        for target in Target:
            with self.subTest(target=target):
                output = (self.skill_output(target) / "SKILL.md").read_text()
                expected = (RENDERER / "tests/fixtures/expected" / target / "SKILL.md").read_text()
                self.assertEqual(output, expected)
                self.assertEqual(
                    (self.skill_output(target) / "references/example.txt").read_bytes(),
                    (self.source / "references/example.txt").read_bytes(),
                )
        pi_manifest = self.repo / "ai-rendered/pi/packages/mzizzi/package.json"
        self.assertEqual(json.loads(pi_manifest.read_text()), {
            "name": "mzizzi-ai", "pi": {"skills": ["./skills"], "subagents": {"agents": ["./agents"]}},
        })
        claude_manifest = self.repo / "ai-rendered/claude/plugins/mzizzi/.claude-plugin/plugin.json"
        self.assertEqual(json.loads(claude_manifest.read_text()), {
            "name": "mzizzi", "description": "Example.", "dependencies": [{"name": "tool", "marketplace": "market"}],
        })
        self.assertFalse((self.repo / "generated").exists())

    def test_new_output_root_leaves_retired_cache_untouched(self):
        retired = self.repo / "generated/pi/packages/mzizzi"
        retired.mkdir(parents=True)
        cache = retired / "keep.txt"
        cache.write_bytes(b"Retired local cache.\n")
        build(self.repo)
        self.assertEqual(
            {path.name for path in (self.repo / "ai-rendered").iterdir()},
            {"claude", "pi"},
        )
        self.assertTrue(all((self.repo / "ai-rendered" / target / MARKER).is_file() for target in Target))
        self.assertEqual(list(retired.iterdir()), [cache])
        self.assertEqual(cache.read_bytes(), b"Retired local cache.\n")
        before = self.snapshot()
        self.assertEqual(build(self.repo, check=True), [])
        self.assertEqual(build(self.repo, check=True), [])
        self.assertEqual(self.snapshot(), before)
        self.assertEqual(cache.read_bytes(), b"Retired local cache.\n")

    def test_long_skill_and_agent_descriptions_stay_on_one_line(self):
        description = "A long description for loader compatibility. " * 10
        description = description.strip()
        self.template.write_text(f'---\ndescription: {description}\n---\nSkill.\n')
        agent = self.repo / "ai/mzizzi/agents/pragmatic-reviewer.md.j2"
        agent.write_text(f'---\ndescription: {description}\n---\nAgent.\n')
        build(self.repo)
        for target in Target:
            skill = self.skill_output(target)
            agent = skill.parent.parent / "agents/pragmatic-reviewer.md"
            for output in (skill / "SKILL.md", agent):
                with self.subTest(target=target, output=output.name):
                    self.assertIn(f"description: {description}", output.read_text().splitlines())

    def test_target_exclusion_removes_bundles_and_rejects_references(self):
        build(self.repo)
        self.template.write_text('---\ndescription: Claude only.\npi: false\n---\nOnly Claude.\n')
        build(self.repo)
        self.assertFalse(self.skill_output(Target.PI).exists())
        self.assertTrue(self.skill_output(Target.CLAUDE).is_dir())
        caller = self.repo / "ai/mzizzi/skills/create-plan-dir/SKILL.md.j2"
        caller.write_text('---\ndescription: Caller.\n---\n{{ Skill("renderer-example") }}\n')
        before = self.snapshot()
        with self.assertRaisesRegex(RenderError, "pi: reference to excluded resource"):
            build(self.repo)
        self.assertEqual(self.snapshot(), before)
        self.template.write_text('---\ndescription: Claude only.\nclaude:\n  unsupported: true\npi: false\n---\n')
        with self.assertRaisesRegex(RenderError, "unsupported claude metadata"):
            build(self.repo, targets=(Target.PI,))

    def test_excluded_namespace_has_no_manifest(self):
        other = self.repo / "ai/other/skills/claude-only"
        other.mkdir(parents=True)
        (other / "SKILL.md.j2").write_text('---\ndescription: Claude only.\npi: false\n---\n')
        build(self.repo)
        self.assertFalse((self.repo / "ai-rendered/pi/packages/other").exists())
        self.assertTrue((self.repo / "ai-rendered/claude/plugins/other/.claude-plugin/plugin.json").is_file())

    def test_references_resolve_across_namespaces_and_resource_templates(self):
        other = self.repo / "ai/other/skills/other-example"
        other.mkdir(parents=True)
        (other / "SKILL.md.j2").write_text(
            '---\ndescription: Another example.\n---\nLoad {{ Skill("renderer-example") }}.\n'
        )
        (self.source / "references/link.md.j2").write_text('See {{ Skill("other-example") }}.\n')
        build(self.repo)
        self.assertEqual(
            (self.skill_output() / "references/link.md").read_text(),
            'See the `other-example` skill.\n',
        )
        other_output = self.repo / "ai-rendered/claude/plugins/other/skills/other-example/SKILL.md"
        self.assertIn("the `mzizzi:renderer-example` skill", other_output.read_text())

    def test_reference_to_a_name_in_two_namespaces_fails(self):
        other = self.repo / "ai/other/skills/renderer-example"
        other.mkdir(parents=True)
        (other / "SKILL.md.j2").write_text('---\ndescription: Same name.\n---\n')
        with self.assertRaisesRegex(RenderError, "skill 'renderer-example' is defined more than once"):
            build(self.repo)

    def test_source_only_templates_render_without_becoming_resources(self):
        templates = self.source / "_templates"
        templates.mkdir()
        (templates / "body.md.j2").write_text('For {{ target }}, load {{ Skill("renderer-example") }}.\n')
        (templates / "notes.txt").write_text("Source notes, not a bundled resource.\n")
        self.template.write_text(
            '---\ndescription: Include example.\n---\n'
            '{% include "mzizzi/skills/renderer-example/_templates/body.md.j2" %}\n'
        )
        build(self.repo)
        for target in Target:
            output = self.skill_output(target)
            self.assertIn(f"For {target}, load the `", (output / "SKILL.md").read_text())
            self.assertFalse((output / "_templates").exists())
            self.assertTrue((output / "references/example.txt").is_file())

    def test_nested_skill_template_is_a_resource_not_an_entrypoint(self):
        nested = self.source / "references/SKILL.md.j2"
        nested.write_text('# Example skill document\n\nSee {{ Skill("renderer-example") }}.\n')
        build(self.repo)
        self.assertEqual(
            (self.skill_output() / "references/SKILL.md").read_text(),
            '# Example skill document\n\nSee the `renderer-example` skill.\n',
        )

    def test_package_caches_are_not_resources_or_drift(self):
        for parent in (self.source.parent, self.source):
            cache = parent / "__pycache__"
            cache.mkdir(exist_ok=True)
            (cache / "ignored.txt").write_text("Not a resource.\n")
        build(self.repo)
        for target in Target:
            output = self.skill_output(target)
            self.assertFalse((output / "__pycache__").exists())
            cache = output / "references/__pycache__"
            cache.mkdir()
            (cache / "ignored.txt").write_text("Not drift.\n")
        self.assertEqual(build(self.repo, check=True), [])

    def test_literal_resources_binary_and_script_mode(self):
        (self.source / "asset.bin").write_bytes(b"\x00\xff{{ untouched }}\r\n")
        script = self.source / "run.sh"
        script.write_bytes(b"#!/bin/sh\nprintf '{{ literal }}\\n'\n")
        script.chmod(0o755)
        build(self.repo)
        for name in ("asset.bin", "run.sh"):
            self.assertEqual((self.skill_output() / name).read_bytes(), (self.source / name).read_bytes())
        if os.name != "nt":
            self.assertEqual(stat.S_IMODE((self.skill_output() / "run.sh").stat().st_mode), 0o755)

    def test_invalid_templates_preserve_previous_output(self):
        cases = (
            ('---\ndescription: Example.\n---\n{{ missing }}', "undefined"),
            ('---\ndescription: Example.\n---\n{{ Skill("missing") }}', "unknown skill"),
            ('---\ndescription: Example.\n---\n{{ Skill(12) }}', "string identity"),
            ('---\ndescription: [broken\n---\n', "renderer-example"),
            ('---\ndescription: Example.\nname: wrong\n---\n', "unsupported shared"),
            ('---\ndescription: Example.\npi:\n  allowed-tools: read\n---\n', "unsupported pi"),
            ('---\ndescription: Example.\nclaude:\n  allowed-tools: [Bash]\n---\n', "must be str"),
            ('---\ndescription: Example.\nclaude:\n  user-invocable: text\n---\n', "must be bool"),
            ('---\ndescription: one\ndescription: two\n---\n', "duplicate metadata"),
            ('---\n- not-a-mapping\n---\n', "must be a mapping"),
            ('---\ndescription: Example.\npi: null\n---\n', "must be a mapping"),
            ('---\ndescription: ""\n---\n', "description must"),
            ('---\ndescription: |\n  First line.\n  Second line.\n---\n', "one physical line per field"),
            ('---\ndescription: Example.\n', "closing frontmatter"),
            ('No frontmatter.\n', "expected YAML"),
        )
        build(self.repo)
        before = self.snapshot()
        for text, message in cases:
            with self.subTest(message=message):
                self.template.write_text(text)
                with self.assertRaisesRegex(RenderError, message) as raised:
                    build(self.repo)
                self.assertIn(str(self.template), str(raised.exception))
                self.assertIn("claude:", str(raised.exception))
                self.assertEqual(self.snapshot(), before)

    def test_collisions_and_names_fail_before_publication(self):
        build(self.repo)
        before = self.snapshot()
        (self.source / "references/example.txt.j2").write_text("Collision.\n")
        with self.assertRaisesRegex(RenderError, "duplicate output"):
            build(self.repo)
        self.assertEqual(self.snapshot(), before)
        (self.source / "references/example.txt.j2").unlink()
        for namespace, name in (("a", "review"), ("b", "review")):
            folder = self.repo / "ai" / namespace / "skills" / name
            folder.mkdir(parents=True)
            (folder / "SKILL.md.j2").write_text('---\ndescription: Collision.\n---\n')
        with self.assertRaisesRegex(RenderError, "output name collision"):
            build(self.repo)
        self.assertEqual(self.snapshot(), before)

    def test_name_limits_and_missing_entrypoint(self):
        longest = self.source.with_name("x" * 64)
        self.source.rename(longest)
        (longest / "SKILL.md.j2").write_text('---\ndescription: Name limit example.\n---\n')
        try:
            build(self.repo)
            output = self.repo / "ai-rendered/pi/packages/mzizzi/skills" / longest.name / "SKILL.md"
            self.assertEqual(yaml.safe_load(output.read_text().split("---")[1])["name"], longest.name)
        finally:
            longest.rename(self.source)
        for name, message in (("bad--name", "invalid skill"), ("x" * 65, "invalid skill")):
            with self.subTest(name=name):
                new = self.source.with_name(name)
                self.source.rename(new)
                (new / "SKILL.md.j2").write_text('---\ndescription: Name limit example.\n---\n')
                try:
                    with self.assertRaisesRegex(RenderError, message):
                        build(self.repo)
                finally:
                    new.rename(self.source)
        self.template.unlink()
        with self.assertRaisesRegex(RenderError, "missing SKILL"):
            build(self.repo)

    def test_check_mode_reports_drift_without_writes(self):
        changes = build(self.repo, check=True)
        self.assertTrue(any("missing:" in change for change in changes))
        self.assertFalse((self.repo / "ai-rendered").exists())
        build(self.repo)
        self.assertEqual(build(self.repo, check=True), [])
        output = self.skill_output() / "SKILL.md"
        output.write_text("Changed.\n")
        stale = self.skill_output() / "old.txt"
        stale.write_text("Stale.\n")
        (self.skill_output() / "references/example.txt").unlink()
        before = self.snapshot()
        changes = build(self.repo, check=True)
        self.assertEqual({change.split(":", 1)[0] for change in changes}, {"changed", "missing", "stale"})
        self.assertEqual(self.snapshot(), before)

    def test_selected_target_removes_stale_files_and_preserves_other_target(self):
        build(self.repo)
        claude = {path: value for path, value in self.snapshot().items() if path.parts[1] == "claude"}
        self.template.write_text('---\ndescription: Changed example.\n---\nChanged.\n')
        stale = self.skill_output() / "stale.txt"
        stale.write_text("Stale.\n")
        build(self.repo, targets=(Target.PI,))
        self.assertFalse(stale.exists())
        self.assertEqual({path: value for path, value in self.snapshot().items() if path.parts[1] == "claude"}, claude)
        shutil.rmtree(self.repo / "ai/mzizzi")
        build(self.repo, targets=(Target.PI,))
        self.assertEqual(list((self.repo / "ai-rendered/pi").iterdir()), [self.repo / "ai-rendered/pi" / MARKER])

    def test_unowned_output_is_not_replaced(self):
        unowned = self.repo / "ai-rendered/pi"
        unowned.mkdir(parents=True)
        (unowned / "keep.txt").write_text("Keep.\n")
        with self.assertRaisesRegex(RenderError, "unowned output"):
            build(self.repo)
        self.assertEqual((unowned / "keep.txt").read_text(), "Keep.\n")
        self.assertFalse((self.repo / "ai-rendered/claude").exists())

    @unittest.skipIf(os.name == "nt", "Symlink creation needs privileges on Windows")
    def test_source_and_output_symlinks_are_rejected(self):
        build(self.repo)
        for root, label in ((self.source, "source"), (self.skill_output(), "output")):
            for name, destination in (("link", self.template), ("__pycache__", self.source)):
                with self.subTest(label=label, name=name):
                    link = root / name
                    link.symlink_to(destination, target_is_directory=destination.is_dir())
                    with self.assertRaisesRegex(RenderError, f"{label} symlinks"):
                        build(self.repo)
                    link.unlink()
        shutil.rmtree(self.repo / "ai-rendered")
        external = self.repo / "external"
        external.mkdir()
        (self.repo / "ai-rendered").symlink_to(external, target_is_directory=True)
        with self.assertRaisesRegex(RenderError, "output symlinks"):
            build(self.repo)
        self.assertEqual(list(external.iterdir()), [])

    def test_publish_failure_restores_previous_target(self):
        build(self.repo)
        before = self.snapshot()
        self.template.write_text('---\ndescription: Changed.\n---\nChanged.\n')
        rename = Path.rename

        def fail_staging(path, destination):
            if path.name == "new":
                raise OSError("Simulated replacement failure")
            return rename(path, destination)

        with patch.object(Path, "rename", fail_staging):
            with self.assertRaisesRegex(OSError, "replacement failure"):
                build(self.repo)
        self.assertEqual(self.snapshot(), before)
        self.assertFalse(list((self.repo / "ai-rendered").glob(".ai-render-*")))

    def test_failed_recovery_preserves_backup_and_reports_its_path(self):
        build(self.repo)
        before = {
            Path(*relative.parts[2:]): value
            for relative, value in self.snapshot().items()
            if relative.parts[1] == "claude"
        }
        self.template.write_text('---\ndescription: Changed.\n---\nChanged.\n')
        rename = Path.rename

        def fail_replacement_and_recovery(path, destination):
            if path.name in ("new", "old"):
                raise OSError("Simulated replacement and recovery failure")
            return rename(path, destination)

        with patch.object(Path, "rename", fail_replacement_and_recovery):
            with self.assertRaisesRegex(RenderError, "previous output remains at") as raised:
                build(self.repo)
        backup, = (self.repo / "ai-rendered").glob(".ai-render-*/old")
        self.assertIn(str(backup), str(raised.exception))
        self.assertEqual(
            snapshot_files(backup),
            before,
        )

    def test_cli_resolves_repo_from_script_and_reports_check_status(self):
        renderer = self.repo / "ai-renderer"
        renderer.mkdir()
        shutil.copy2(RENDERER / "render_ai.py", renderer / "render_ai.py")
        command = [sys.executable, str(renderer / "render_ai.py")]
        missing = subprocess.run(command + ["--check"], cwd=renderer, capture_output=True, text=True)
        self.assertEqual(missing.returncode, 1)
        self.assertIn("missing:", missing.stdout)
        first = subprocess.run(command, cwd=renderer, capture_output=True, text=True)
        self.assertEqual(first.returncode, 0, first.stderr)
        before = self.snapshot()
        second = subprocess.run(command, cwd=renderer, capture_output=True, text=True)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(self.snapshot(), before)
        checked = subprocess.run(command + ["--check"], cwd=renderer, capture_output=True, text=True)
        self.assertEqual(checked.returncode, 0, checked.stderr)
        self.assertEqual(self.snapshot(), before)
        self.template.write_text('---\ndescription: Changed example.\n---\nChanged.\n')
        pi_only = subprocess.run(command + ["--target", "pi"], cwd=renderer, capture_output=True, text=True)
        self.assertEqual(pi_only.returncode, 0, pi_only.stderr)
        after = self.snapshot()
        self.assertEqual(
            {path: value for path, value in after.items() if path.parts[1] == "claude"},
            {path: value for path, value in before.items() if path.parts[1] == "claude"},
        )
        self.assertIn("Changed.", (self.skill_output() / "SKILL.md").read_text())
        self.assertFalse((self.repo / "generated").exists())
        checked_pi = subprocess.run(command + ["--target", "pi", "--check"], cwd=renderer, capture_output=True, text=True)
        self.assertEqual(checked_pi.returncode, 0, checked_pi.stderr)
        self.assertEqual(self.snapshot(), after)


if __name__ == "__main__":
    unittest.main()
