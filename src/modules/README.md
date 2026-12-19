# Domain modules

Business rules live under `src/modules`, grouped by domain rather than transport or page.

Planned MVP domains:

- `auth`: administrator access boundary; Better Auth serves the internal administrator flow only;
- `learner-identity`: learner accounts, protected external identities, Client Sessions, profile and verified phone commands, administrator support operations, and the account-closure coordinator seam; formal `/api/v1` transport and real Provider adapters are delivered separately;
- `content`: words, senses, examples, questions and validation; B1 contains the content CRUD and Revision transitions, while `content/generation` contains the B2 versioned contracts, guards, the single Mock adapter, Run/Job repository, Worker processor and PostgreSQL-backed Admin query service;
- `review`: draft, in-review and approved revision workflow;
- `release`: immutable content release assembly and activation;
- `learning-facts`: frozen client training sessions and question state; append-only attempts, projections, revocation and closure integration follow the active Learning Facts tickets;
- `tts`: reviewed text to cached audio assets;
- `agent`: represented by the constrained `content/generation` offline workflow; runtime explanation remains out of scope;
- `audit`: privileged operation records; B1 contains the append-only table and shared write service.

Route Handlers, Server Actions and workers must delegate to module services instead of implementing business rules inline.
