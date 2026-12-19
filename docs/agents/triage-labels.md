# Triage Labels

The skills speak in terms of five canonical triage roles. New work uses these labels in this repository's GitHub Issues. Existing local Markdown records use the same strings in their `Status:` metadata; historical verification and archive conventions remain in [issue-tracker.md](issue-tracker.md#historical-local-status-and-verification).

| Canonical role | GitHub label / historical local status | Meaning |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | Maintainer needs to evaluate this issue |
| `needs-info` | `needs-info` | Waiting on reporter for more information |
| `ready-for-agent` | `ready-for-agent` | Fully specified, ready for an AFK agent |
| `ready-for-human` | `ready-for-human` | Requires human work or acceptance |
| `wontfix` | `wontfix` | Will not be actioned |

When a skill mentions a canonical role, use the corresponding GitHub label for new work.

`claimed` and `resolved` remain execution states in historical local records, not additional GitHub triage labels. Close an issue only after recording its scoped result and verification evidence.
