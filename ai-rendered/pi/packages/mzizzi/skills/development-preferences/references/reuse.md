# Reuse

New code does not re-implement something the codebase already has.

Go looking rather than waiting to notice. For each meaningful block the diff adds, grep the shared and utility modules, the files next to the change, and anywhere the repo keeps common helpers. Names are unreliable — the existing helper is often called something you wouldn't guess — so search by what the code _does_: the string it formats, the error it wraps, the retry it performs.

If a helper already does the job, name it and give its path. If no helper fits, ask whether one shared implementation should own the duplicated behavior or value. Check across modules and languages, including scripts and the libraries that call them. Name the copies, where the shared logic belongs and how each caller would use it.

Other forms of duplication:

- A near-copy of an existing helper with one small difference — usually the helper wants a parameter rather than a twin.
- Hand-rolled versions of things the language's standard library or an already-imported dependency provides. Check what the file imports before proposing a new dependency, and don't propose adding one just to delete a few lines.
- The same logic appearing twice, even if only one copy is in the diff. Count an extraction that touches existing callers outside the diff as `contained` or `invasive`.
- Something important has no name. Readers and callers handle it as a bare value.

Keep separate implementations when the copies are diverging or change for different reasons.
