# Idiomatic Python

Code uses the standard library type where one exists instead of hand-rolling it, and annotates its function signatures.

What to look for:

- A module-level tuple, list, or set of string literals serving as a closed vocabulary, with values validated against it by a membership test. `enum.StrEnum` keeps that runtime guard and adds a type checker that rejects a bad spelling at the call site.
- A function with an unannotated parameter or return, including private helpers, `-> None`, and `*args`/`**kwargs`. Test functions are exempt.
