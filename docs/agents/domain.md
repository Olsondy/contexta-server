# Domain Docs

How the engineering skills should consume this repository's domain documentation.

## Before exploring, read these

- `CONTEXT.md` at the repository root for domain terminology.
- Relevant ADRs under `docs/decisions/`.
- The topic-specific documents listed in [the task reading map](reading-map.md).

If a referenced file does not exist, proceed silently. Do not suggest creating domain documentation before a real terminology or decision gap appears.

## File structure

This is a single-context repository:

```text
/
├── CONTEXT.md
├── docs/
│   ├── agents/
│   └── decisions/
└── src/
```

`docs/decisions/` is the repository's established ADR directory. Do not create a parallel `docs/adr/` directory.

## Use the glossary's vocabulary

When output names a domain concept—in an issue title, refactor proposal, hypothesis, or test name—use the term defined in `CONTEXT.md`.

If a needed concept is missing, reconsider whether the term belongs to the project. Record a genuine terminology gap for `domain-modeling`.

## Flag ADR conflicts

If proposed work contradicts an accepted ADR, surface the conflict explicitly instead of silently overriding the decision.
