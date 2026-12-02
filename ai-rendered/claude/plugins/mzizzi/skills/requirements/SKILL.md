---
name: requirements
description: Write a REQUIREMENTS.md document that states high level goals and requirements for a project or feature. Use when creating or modifying `REQUIREMENTS*.md` files.
argument-hint: '[path] <what the requirements are for>'
disable-model-invocation: false
user-invocable: true
---

# Requirements

- Write to the path the user names, otherwise `REQUIREMENTS.md` in the directory of the thing it describes.
- Draft from the user's description and the context they point to, following the template and rules below.
- To review an existing document, rewrite what breaks the rules below.
- Finish by showing the path to the document and a concise high level bullet list summary of changes made.

## Requirements Document Template

<!-- prettier-ignore -->
```markdown
# [Name of the thing]

## Goal

[Written as "Goal Section" below says]

## Requirements

### [Short name of the requirement]

- **Requirement:** [written as "Requirements Section" below says]
- **Why:** [written as "Requirements Section" below says]
```

## Rules and Guidelines

### Whole Document Guidance

- Standalone: no references to other plan or brainstorm documents.
- Succinctly describe the desired state:
  - Not how it came up or the history behind it
  - No comparison with what exists
  - No current state or known defects
- Nothing beyond the template: no questions, open questions, status or next steps. This is not a history or logfile.

### Goal Section

- What the thing is and what it is for, from the user's description, in their terms.
- Keep this section concise. A reader should be able to quickly determine the goal.
- It should convey the high level goal / intent of the project or feature.

### Requirements Section

- One requirement per entry. An item from the user that states an aim belongs in the Goal.
  - When several things need the same capability, write one requirement that lists them. Name categories rather than listing every item.
- State what the thing must do, not how it is built or the workflow a user runs with it. Name a technology, file, setting or piece of code only when the user requires it.
- A **Why** carries the requirement's _weight_, not just its direction, so nobody second-guesses it later: the need behind it and what it rules out. A trivial requirement gets a one-line Why.
