# Altitude

Trace the call path and check other callers. Does this responsibility belong here, or does the code compensate for a problem elsewhere?

A fix may be too shallow when several callers repair the same value, shared code accumulates special cases, or a rule lives in one entry point but applies to others.

A fix may be too deep when it generalizes shared code for one caller or adds a layer for a single implementation.

Writing the proposal:

- Name where the responsibility belongs and what the move simplifies for callers.
- In **behavior**, state the trade-offs, including any guarantees the move would weaken.
- Rate **effort** by the edits needed across the affected code and its callers, not by the depth of the fix.
