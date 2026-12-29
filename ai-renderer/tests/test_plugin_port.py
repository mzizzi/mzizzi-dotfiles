from pathlib import Path
import re
import shutil
import tempfile
import unittest

from test_pilot_skills import REPO, skill_document
from render_ai import Target, build


class PluginPortTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="ai-plugin-port-")
        self.addCleanup(temporary.cleanup)
        self.repo = Path(temporary.name)
        shutil.copytree(REPO / "ai", self.repo / "ai")
        build(self.repo)

    def package(self, target):
        kind = "plugins" if target == Target.CLAUDE else "packages"
        return self.repo / "ai-rendered" / target / kind / "mzizzi"

    def test_pi_workflows_forward_arguments_without_claude_tool_calls(self):
        claude_skills = self.package(Target.CLAUDE) / "skills"
        skills = self.package(Target.PI) / "skills"
        expected = {path.name for path in claude_skills.iterdir()}
        self.assertEqual({path.name for path in skills.iterdir()}, expected)
        for name in sorted(expected):
            with self.subTest(skill=name):
                metadata, body = skill_document(skills / name / "SKILL.md")
                claude_metadata, claude_body = skill_document(claude_skills / name / "SKILL.md")
                description = claude_metadata["description"]
                if name == "auto-brainstorm":
                    description = description.replace("mzizzi:complex", "mzizzi.complex")
                self.assertEqual(metadata, {
                    "name": name,
                    "description": description,
                    "disable-model-invocation": claude_metadata["disable-model-invocation"],
                })
                forbidden = ["Skill(skill:", "Agent(subagent_type:", "SendMessage", "run_in_background:"]
                if name not in {"prepare-feature-branch", "review-pr"}:
                    forbidden.extend(["EnterWorktree(", "ExitWorktree("])
                if name != "implement-plan":
                    forbidden.extend(["TaskCreate", "TaskUpdate"])
                for token in forbidden:
                    self.assertNotIn(token, body)
                self.assertNotRegex(body, r"mzizzi:[a-z-]+")
                for args in re.findall(r'Skill\(skill: "[a-z-]+",\s*args: "([^"]*)"\)', claude_body):
                    self.assertIn(args, body)

    def test_quality_target_templates_keep_shared_review_workflow(self):
        source = self.repo / "ai/mzizzi/skills/fix-quality"
        self.assertEqual(
            (source / "SKILL.md.j2").read_text(),
            '{% include "mzizzi/skills/fix-quality/_templates/" ~ target ~ ".md.j2" %}\n',
        )
        shared = (source / "_templates/shared.md.j2").read_text()
        self.assertNotIn("if target", shared)
        for heading in ("## 1. Resolve", "## 5. Triage", "## 6. Apply", "## 8. Report"):
            self.assertIn(heading, shared)
        for target in Target:
            template = (source / f"_templates/{target}.md.j2").read_text()
            self.assertIn('{% extends "mzizzi/skills/fix-quality/_templates/shared.md.j2" %}', template)
            self.assertNotIn("if target", template)
        self.assertIn('Agent(subagent_type:', (source / "_templates/claude.md.j2").read_text())
        self.assertIn('subagent({ workflow:', (source / "_templates/pi.md.j2").read_text())

    def _skill_body(self, name: str, target: Target = Target.PI) -> str:
        return skill_document(self.package(target) / "skills" / name / "SKILL.md")[1]

    def test_pi_adaptations_keep_live_interviews_review_order_and_stop_conditions(self):
        interview = self._skill_body("auto-brainstorm")
        self.assertIn('async: true', interview)
        self.assertIn('contact_supervisor({ reason: "need_decision"', interview)
        self.assertIn('subagent_supervisor({ action: "reply", replyTo:', interview)
        self.assertIn("must not finish between questions", interview)
        self.assertIn("On `STOP`, finish and exit", interview)
        self.assertIn("Use supervisor replies for the interview", interview)
        self.assertIn("reply `STOP` to its pending request", interview)
        self.assertIn('action: "stop"', interview)
        self.assertNotIn('action: "resume"', interview)
        self.assertNotIn("latest interviewee run id", interview)
        self.assertNotIn("answer it and stop", interview)
        self.assertIn("It defaults to 2.", interview)
        self.assertIn("do not review again", interview)
        quality = self._skill_body("fix-quality")
        self.assertIn("runs.all(", quality)
        self.assertIn('context: "fresh"', quality)
        self.assertIn("strictly read-only", quality)
        self.assertIn('acceptance: { level: "none", reason: "read-only quality review" }', quality)
        self.assertIn("on every item", quality)
        self.assertIn("Require proposals or `No material findings.`", quality)
        self.assertIn("incomplete coverage are unavailable, never clean reviews", quality)
        self.assertIn("Do not substitute an acceptance ledger", quality)
        self.assertIn("including step 6", quality)
        self.assertIn("report its exact error and missing coverage", quality)
        sweep = self._skill_body("fix-all")
        self.assertLess(sweep.index("../fix-correctness/SKILL.md"), sweep.index("../fix-quality/SKILL.md"))
        self.assertLess(sweep.index("../fix-quality/SKILL.md"), sweep.index("../fix-comments/SKILL.md"))
        self.assertIn("If fix-correctness stops without reviewing, stop", sweep)
        plan = self._skill_body("create-plan")
        self.assertIn("never ask the user a question", plan)
        self.assertIn("If the decider fails, report the blocker and stop", plan)
        self.assertIn("/skill:implement-plan <target file path>", plan)
        self.assertNotIn("deferred until worktree support exists", plan)
        review = self._skill_body("adversarial-review")
        self.assertIn('agent: "mzizzi.adversarial-reviewer"', review)
        self.assertIn('context: "fresh"', review)
        self.assertIn("outputSchema", review)
        self.assertIn("structured_output", review)
        self.assertNotIn("not Pi core", review)
        self.assertIn("Do not finish with prose", (self.package(Target.PI) / "skills/adversarial-review/scripts/lib/review.mjs").read_text())
        self.assertIn("ignore any partial artifact", review)
        self.assertNotIn("cross-model", self._skill_body("fix-correctness"))
        self.assertNotIn("codex-adversarial-review", plan)

    def test_worktree_policy_is_shared_across_harnesses(self):
        claude = self._skill_body("prepare-feature-branch", Target.CLAUDE)
        pi = self._skill_body("prepare-feature-branch", Target.PI)
        prepare = pi[pi.index("## Step 3"):]
        self.assertEqual(prepare, claude[claude.index("## Step 3"):])
        self.assertRegex(prepare, r"`EnterWorktree`.*`path`.*<WORKTREE_PATH>")
        self.assertIn("git worktree add -b <BRANCH> -- <WORKTREE_PATH> HEAD", prepare)
        self.assertRegex(prepare, r"uncommitted source edits.*missing.*transfer")
        self.assertRegex(prepare, r"unrelated destination edits.*Step 2")
        self.assertIn('git add -- <plan dir> && git commit --only -m "plan: <SLUG>" -- <plan dir>', prepare)

        for target in Target:
            implementation = self._skill_body("implement-plan", target)
            self.assertRegex(implementation, r"prepared checkout.*absolute path.*plan document")
            self.assertIn("--plan <plan document path> --strictness=high --apply=all", implementation)

        claude = self._skill_body("review-pr", Target.CLAUDE)
        pi = self._skill_body("review-pr", Target.PI)
        self.assertIn('ExitWorktree(action: "keep")', claude)
        self.assertNotIn("ExitWorktree", pi)
        self.assertIn("`pwd -P`", pi)
        for review, destination in ((claude, "<start>"), (pi, "<cwd>")):
            steps = (
                "git worktree add --detach",
                "`EnterWorktree`",
                "--apply=none --base origin/<baseRefName>",
                f"`EnterWorktree` alone with `path` set to `{destination}`",
                "git rev-parse --show-toplevel",
                "reflog",
                "git status --porcelain --ignored --untracked-files=all",
                "git worktree remove <path>",
            )
            position = 0
            for step in steps:
                position = review.index(step, position) + len(step)
            self.assertNotIn("git worktree remove --force", review)

    def test_pi_delegation_uses_the_prepared_checkout(self):
        prepare = self._skill_body("prepare-feature-branch")
        self.assertNotIn("rerun the same command with elevated permissions", prepare)
        self.assertIn("Require `ACTION=stay`", prepare)
        self.assertIn("`PLAN_DIR_DIRTY=no` and `OTHER_DIRTY=no`", prepare)
        self.assertIn("stop before mutation", prepare)
        implementation = self._skill_body("implement-plan")
        self.assertIn("delegated checkout check", implementation)
        self.assertIn("needs the nested `subagent` tool", implementation)
        _, preparation, tracking, delegation, review, _ = re.split(
            r"^## Step [1-5]:", implementation, flags=re.M
        )
        self.assertIn("../prepare-feature-branch/SKILL.md", preparation)
        self.assertIn("TaskUpdate", tracking)
        self.assertIn("subagent({", delegation)
        self.assertIn("../fix-all/SKILL.md", review)
        self.assertIn("for a phase that is large or independent", implementation)
        self.assertIn('cwd:"<selected absolute cwd>"', implementation)
        self.assertIn('options:{context:"fresh"}', implementation)
        self.assertNotRegex(implementation, r"worktree\s*:\s*true")


if __name__ == "__main__":
    unittest.main()
