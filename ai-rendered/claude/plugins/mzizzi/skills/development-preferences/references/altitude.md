# Altitude

Before reading the diff, use the requirements and surrounding code to sketch the simplest design that meets the need. Follow the call path from the input to the code that owns the behavior. Check who else uses it.

Compare that design with the whole change:

- Could an existing component handle the requirement? Name it and show how the callers would use it.
- What state, steps or interfaces could disappear? Check whether the simpler design moves the same work to callers.
- Which guarantees would change? Check failure and interruption paths as well as successful calls.

Signals the change is too shallow:

- Special cases layered onto shared infrastructure: an `if` for one caller, file type, or environment inside code everything routes through. Individually cheap, collectively unreadable. Generalize the mechanism so the case takes the general path.
- Defensive patching downstream: normalizing, re-checking, or repairing a value that should have been correct where it was produced. Ask why it arrives wrong.
- Repeated fixes to the same code — the history shows this patched before; the design at that point is the problem.
- Logic at the wrong layer: business rules in a transport handler, formatting in a data model, a permission check in a view. Missed when a second caller appears.
- A caller compensating for its callee — every caller doing the same fixup means the callee should do it.

Signals the change is too deep:

- Generalizing for one caller: reworking a shared mechanism when a local change would do.
- An abstraction layer for a single implementation.

Writing the proposal:

- Propose a different design only when it removes real complexity or puts a responsibility where it belongs. Name the affected code and what would go away.
- In **behavior**, name any guarantee the alternative weakens and when the difference matters. Present that trade-off for a decision, not as a behavior-preserving cleanup.
- Mark deep changes as `invasive` and note what else would have to move.
