import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

import yaml

RENDERER = Path(__file__).resolve().parent.parent
REPO = RENDERER.parent
sys.path.insert(0, str(RENDERER))
from render_ai import RenderError, Target, build

MODELS = json.loads((REPO / "ai/models.json").read_text())
SOL = f"openai-codex/{MODELS['sol']}"
ASTRA = f"openai-codex/{MODELS['astra']}"


class AgentTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.repo = Path(temporary.name)
        shutil.copytree(REPO / "ai", self.repo / "ai")
        self.source = self.repo / "ai/mzizzi/agents/pragmatic-reviewer.md.j2"

    def output(self, target, name="pragmatic-reviewer"):
        packages = "plugins" if target == Target.CLAUDE else "packages"
        return self.repo / "ai-rendered" / target / packages / "mzizzi/agents" / f"{name}.md"

    def test_pi_agents_mirror_claude_instructions_with_target_settings(self):
        build(self.repo)
        cases = (
            ("pragmatic-reviewer", ASTRA, "medium"),
            ("standard", ASTRA, "medium"),
            ("complex", ASTRA, "high"),
            ("simple", SOL, "high"),
        )
        for name, model, thinking in cases:
            with self.subTest(agent=name):
                _, claude_metadata, claude_body = self.output(Target.CLAUDE, name).read_text().split("---", 2)
                _, pi_metadata, pi_body = self.output(Target.PI, name).read_text().split("---", 2)
                self.assertEqual(yaml.safe_load(pi_metadata), {
                    "name": name, "package": "mzizzi",
                    "description": yaml.safe_load(claude_metadata)["description"],
                    "model": model, "thinking": thinking,
                    "advertise": True, "defaultContext": "fresh",
                    "systemPromptMode": "replace", "inheritProjectContext": True,
                    "inheritGlobalContext": True, "inheritSkills": True,
                    **({"allowNestedSubagents": True} if name == "standard" else {}),
                })
                self.assertEqual(pi_body, claude_body.replace(
                    "the `mzizzi:development-preferences` skill", "the `development-preferences` skill",
                ))

    def test_delegator_has_portable_roles_and_native_nested_delegation(self):
        build(self.repo)
        for target in Target:
            with self.subTest(target=target):
                _, metadata, body = self.output(target, "delegator").read_text().split("---", 2)
                metadata = yaml.safe_load(metadata)
                self.assertEqual(metadata["model"], "opus" if target == Target.CLAUDE else SOL)
                if target == Target.PI:
                    self.assertNotIn("experimental", metadata)
                    self.assertIs(metadata["allowNestedSubagents"], True)
                    self.assertEqual(metadata["thinking"], "high")
                    self.assertIn("subject to stricter harness limits", body)
                    self.assertIn("below 150k tokens", body)
                    self.assertIn("not runtime-enforced caps", body)
                else:
                    self.assertNotIn("allowNestedSubagents", metadata)
                for role in ("standard", "simple", "complex"):
                    separator = ":" if target == Target.CLAUDE else "."
                    self.assertIn(f"the `mzizzi{separator}{role}` agent", body)
                container = "plugin" if target == Target.CLAUDE else "package"
                self.assertIn(f"agents from the mzizzi {container} to preserve context", body)
                self.assertIn("up to 10", body)

    def test_claude_agents_disallow_artifact_except_artifact_variants(self):
        build(self.repo)

        def claude(name):
            _, metadata, body = self.output(Target.CLAUDE, name).read_text().split("---", 2)
            return yaml.safe_load(metadata), body

        for name in ("delegator", "standard", "simple", "complex", "pragmatic-reviewer"):
            with self.subTest(agent=name):
                self.assertEqual(claude(name)[0]["disallowedTools"], "Artifact")
        for base in ("standard", "simple"):
            with self.subTest(agent=f"{base}-artifact"):
                base_metadata, base_body = claude(base)
                metadata, body = claude(f"{base}-artifact")
                self.assertNotIn("disallowedTools", metadata)
                self.assertEqual(
                    (metadata["model"], metadata["effort"]), (base_metadata["model"], base_metadata["effort"]),
                )
                self.assertEqual(body, base_body)
                self.assertFalse(self.output(Target.PI, f"{base}-artifact").exists())
        _, delegator = claude("delegator")
        self.assertIn(
            "goes to the `mzizzi:standard-artifact` agent or the `mzizzi:simple-artifact` agent", delegator,
        )
        self.assertNotIn("Artifact", self.output(Target.PI, "delegator").read_text())

    def test_claude_agents_compact_at_400k(self):
        build(self.repo)
        agents = sorted(self.output(Target.CLAUDE).parent.glob("*.md"))
        self.assertEqual(len(agents), 7)
        for path in agents:
            with self.subTest(agent=path.stem):
                self.assertEqual(yaml.safe_load(path.read_text().split("---", 2)[1])["autoCompactWindow"], 400000)
        self.assertNotIn("autoCompactWindow", self.output(Target.PI).read_text())

    def test_adversarial_reviewer_is_pi_only_with_explicit_tools(self):
        build(self.repo)
        self.assertFalse(self.output(Target.CLAUDE, "adversarial-reviewer").exists())
        _, metadata, body = self.output(Target.PI, "adversarial-reviewer").read_text().split("---", 2)
        metadata = yaml.safe_load(metadata)
        self.assertEqual(metadata["model"], ASTRA)
        self.assertEqual(metadata["thinking"], "high")
        self.assertEqual(metadata["tools"], "read, grep, find, ls, bash")
        self.assertEqual(metadata["acceptanceRole"], "read-only")
        self.assertEqual(metadata["defaultContext"], "fresh")
        self.assertFalse(metadata["inheritSkills"])
        self.assertIn("structured_output", body)
        self.assertIn("Do not write the output artifact yourself", body)

    def test_agent_references_resolve_across_namespaces(self):
        folder = self.repo / "ai/other/agents"
        folder.mkdir(parents=True)
        (folder / "reviewer.md.j2").write_text('---\ndescription: Review.\n---\nReview.\n')
        self.source.write_text('---\ndescription: Review.\n---\n{{ Agent("other:reviewer") }}\n')
        build(self.repo)
        self.assertIn("the `other:reviewer` agent", self.output(Target.CLAUDE).read_text())
        self.assertIn("the `other.reviewer` agent", self.output(Target.PI).read_text())
        manifest = self.repo / "ai-rendered/pi/packages/other/package.json"
        self.assertEqual(json.loads(manifest.read_text())["pi"], {"subagents": {"agents": ["./agents"]}})
        self.source.write_text('---\ndescription: Review.\n---\n{{ Agent("development-preferences") }}\n')
        with self.assertRaisesRegex(RenderError, "unknown agent"):
            build(self.repo)

    def test_invalid_agent_metadata_leaves_previous_output(self):
        build(self.repo)
        before = self.output(Target.PI).read_bytes()
        for field in (
            "claude:\n  permissionMode: plan",
            "pi:\n  inheritGlobalContext: wrong",
            "pi:\n  allowNestedSubagents: wrong",
            "pi:\n  tools: [read, bash]",
            "pi:\n  acceptanceRole: reviewer",
            "claude:\n  experimental:\n    unknown: 1h",
            "claude:\n  experimental:\n    cacheTtl: false",
            "claude:\n  autoCompactWindow: 99999",
            "claude:\n  autoCompactWindow: 400k",
            "claude:\n  autoCompactWindow: true",
            "pi:\n  model: |\n    First line.\n    Second line.",
        ):
            with self.subTest(field=field):
                self.source.write_text(f'---\ndescription: Review.\n{field}\n---\nReview.\n')
                with self.assertRaises(RenderError):
                    build(self.repo, targets=(Target.PI,))
                self.assertEqual(self.output(Target.PI).read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
