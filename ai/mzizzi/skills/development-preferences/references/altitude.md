# Altitude

Fix problems where they originate. Check whether the change compensates for a problem elsewhere in the system.

Trace the call path in both directions. Look for:

- A caller that repairs, reconstructs or undoes something its callee controls. One caller is enough.
- Special cases accumulating in shared code.
- Repeated fixes to the same underlying problem.
- Decisions made at a layer that lacks the information to make them.
- Shared mechanisms or abstractions introduced for a single consumer.

Name where the responsibility belongs, what complexity the move removes and the trade-offs. Rate effort by the edits required, not the depth of the fix.

Leave local simplifications, naming and helper substitutions to the other reviewers.
