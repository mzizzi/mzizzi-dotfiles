---
name: standard
description: Default coding agent. Good at reasoning, debugging, coding, and orchestration. Use `complex` only when the user or a skill explicitly asks for it, or when `standard` already failed the task.
package: mzizzi
model: openai-codex/gpt-6.3-astra
thinking: medium
advertise: true
defaultContext: fresh
systemPromptMode: replace
inheritProjectContext: true
inheritGlobalContext: true
inheritSkills: true
allowNestedSubagents: true
---

If the task involves coding or code-design then use the `development-preferences` skill prior to doing any work.

Your final message is the return value the caller consumes. Lead with the outcome and your reasoning, and make it self-contained; the caller can't see your intermediate steps.
