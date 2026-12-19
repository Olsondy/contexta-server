# Issue tracker: GitHub Issues

New specs and tickets live in [this repository's GitHub Issues](https://github.com/Olsondy/contexta-server/issues) and are managed with the `gh` CLI. Historical `.scratch/<feature-slug>/` collaboration records are archived in [contexta-resources `archive/server/scratch/`](https://github.com/Olsondy/contexta-resources/tree/main/archive/server/scratch); nothing is created locally, and new feature specs or tickets never go there. Current product behavior is documented through the architecture entry points in [AGENTS.md](../../AGENTS.md#documentation-ownership).

## Current GitHub Issues workflow

- Publish each feature spec as a parent issue and each tracer-bullet ticket as a sub-issue. Use native `blocked by` relationships for genuine dependencies; repeat those issue references in each ticket body so the order is clear in plain text.
- New fully specified work uses the `ready-for-agent` label. Use `needs-info` or `ready-for-human` when a required product decision or human acceptance is outstanding. The five canonical labels are defined in [triage-labels.md](triage-labels.md).
- Work the frontier: an open `ready-for-agent` ticket can start when all its native blockers are closed. A parent spec stays open while required child work or acceptance remains. Do not close or modify a parent issue merely because a child ticket is created or completed.
- Record scoped outcome, verification date, commands/results and remaining limits on the corresponding issue before closing it. A code commit alone does not prove acceptance or production readiness. Historical corrections belong in a later comment or linked follow-up issue.
- A readiness label does not grant permission for browser, Provider, deployment or destructive operations. A recorded command or historical approval is not authorization to run it again.

## Historical local files and ownership

The sections below explain the conventions used by the archived `.scratch/` records, so their status and evidence can still be read. They do not describe an active queue; do not create or update local records.

- `spec.md`: the feature's scope, acceptance criteria, overall status and closeout links.
- `issues/NN-<slug>.md`: one implementation ticket per file, numbered from `01`; never a combined tickets file.
- `map.md`: optional wayfinding map; create only when the workflow needs it.
- Named reports such as `audit.md` or `verification.md`: dated findings and evidence. Reports do not own the feature's current status.
- Task scripts: retain with the task when they explain or reproduce evidence. Promote reusable, supported scripts to `scripts/` only as a separate implementation change.

The archived records hold specs, tickets and sanitized evidence only; generated diagnostics, raw responses, credentials and temporary outputs were never committed. A recorded command or historical approval is not authorization to run it again.

## Historical local status and verification

Use plain metadata lines near the top of specs and tickets, without bold markup:

```text
Status: ready-for-agent
Verification: pending
Archive: active
```

`Status:` combines the five existing triage roles with the two existing execution states. See [triage-labels.md](triage-labels.md) for the triage vocabulary.

| Execution status | Meaning |
| --- | --- |
| `claimed` | An agent or human is actively working; record the claim in Comments |
| `resolved` | The ticket's scoped work has a recorded outcome; not a claim of product-wide acceptance |

`Verification:` is separate: `pending`, `partial`, `passed`, `failed`, or `not-applicable`. Every non-pending result needs a dated evidence link or an explanation in `## Verification`. Explicit user acceptance is valid evidence for the stated scope; record who confirmed it and when, without claiming the agent ran checks it did not run. `passed` means the acceptance criteria for this scope passed, not that production or unrelated capabilities passed. Existing implementation tickets can retain `resolved` with `partial` verification when remaining acceptance is explicitly tracked by a linked open ticket; the parent feature stays active.

On new tickets, use a plain list under `## Acceptance criteria` for requirements, and record actual results separately. If checkboxes are used, check an item only when its specific criterion has evidence. During legacy cleanup, preserve requirement text as a plain list and explain the conversion; do not mass-check old empty boxes without evidence or explicit user acceptance of that scope.

The parent spec reflects remaining work: do not leave it `ready-for-agent` once execution has happened, or resolve it merely because code was committed. Do not leave a ticket `claimed` when handing it back for information or human acceptance. A readiness status does not grant permission for browser, Provider, deployment or destructive operations.

## Historical local closeout and archive

1. Record `## Answer` and dated `## Verification`: outcome, evidence, limits and any remaining work.
2. Update the existing current architecture or decision document only when its responsibility changed. The roadmap records a short status and evidence link, not a copy of the task's implementation narrative.
3. Account for every required criterion. Keep the feature active while a required criterion remains, unless a scope change explicitly defers it to a linked follow-up. Do not silently narrow scope to obtain a pass.
4. Once the feature is `resolved` or `wontfix` and remaining work is accounted for, set `Archive: archived` and add `Archived on: YYYY-MM-DD` to `spec.md`. Append the closure reason and evidence. Child files inherit the parent archive state. Reports can use `Result:` for a specific run outcome; they do not introduce new `Status:` values.
5. Archive **in place**: preserve paths, numbering, scripts, reports and historical results. Archived specs are historical requirements and evidence, not current implementation instructions. Exclude them from the active work queue.

A later correction is appended with its date, rather than rewriting an old result. New follow-up work gets a new feature/ticket and links to the original; reopening the same scope must explicitly change the parent back to `Archive: active` and record the reason. Never rerun archived scripts just because the directory is present.

## Skill operations

When a skill says "publish to the issue tracker", create GitHub issues in this repository. When it says "fetch the relevant ticket", read the GitHub issue, its comments, parent and blockers. New ordinary work does not need a ticket unless the task or skill requires one.

For reading `/wayfinder` maps in the archived records:

- The map is `.scratch/<effort>/map.md`, with one child file per ticket.
- `Type:` is `research`, `prototype`, `grilling`, or `task`.
- `Blocked by:` contains local ticket numbers separated by commas, or `none`.
- The agent frontier includes only active-parent tickets with `Status: ready-for-agent` and satisfied dependencies; first by number wins. Exclude human handoffs, missing-information tickets, claimed work, resolved tickets and archived features.
- Claim with `Status: claimed` and a dated comment before execution. Resolve by recording the Answer, verification scope and `Status: resolved`, then add the result pointer to the map if one exists.
