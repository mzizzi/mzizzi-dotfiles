# Altitude

Start from the requirements, not the implementation. Trace the call path and check other callers. Sketch the simplest design that meets the requirements.

Compare that design with the whole change:

- Could an existing component handle the requirement? Name it and show how the callers would use it.
- What state, steps or interfaces could disappear? Check whether the simpler design moves the same work to callers.
- Which guarantees would change? Check failure and interruption paths as well as successful calls.

A fix may be too shallow when several callers repair the same value, shared code accumulates special cases, or a rule lives in one entry point but applies to others.

A fix may be too deep when it generalizes shared code for one caller or adds a layer for a single implementation.

Writing the proposal:

- Propose a different design only when it removes real complexity or puts a responsibility where it belongs. Name the affected code and what would go away.
- In **behavior**, name any guarantee the alternative weakens and when the difference matters. Present that trade-off for a decision, not as a behavior-preserving cleanup.
- Rate **effort** by the edits needed across the affected code and its callers, not by the depth of the fix.
