<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/edition-loom-quill-thread-dark.svg" />
    <img src="public/brand/edition-loom-quill-thread-light.svg" alt="Edition Loom" width="96" />
  </picture>
</p>

<h1 align="center">Edition Loom</h1>
<p align="center"><strong>Content Operations Studio</strong></p>
<p align="center">English · <a href="README.zh-CN.md">简体中文</a></p>

Edition Loom is an AI-assisted content operations studio. Content generation agents draft material from plans that people confirm, and editors review it and publish it as versioned releases, all in one workspace. The content domain available today is English vocabulary practice.

`contexta-server` contains the studio, its background worker, and the versioned REST API for **Contexta**, a WeChat Mini Program for vocabulary practice in context.

## How it works

```mermaid
flowchart LR
    A[Base vocabulary] --> B[Confirmed content plan]
    B --> C[Draft Revision]
    C --> D[Human review]
    D --> E[Wordbook Release]
    E --> F[Client]
```

- **Plan content.** Work with a content operations assistant to define the learning purpose, topic, vocabulary, and generation requirements.
- **Generate drafts.** A background worker runs confirmed plans and validates the resulting content, including contextual readings and practice questions.
- **Review and publish.** Editors refine drafts, reviewers approve revisions, and authorized publishers activate immutable wordbook releases. Eligible earlier releases can be reactivated for rollback.
- **Deliver to learners.** The Client API serves released vocabulary, readings, questions, and available audio, alongside learner accounts and learning progress. The client reads frozen content without making model calls during study.

## Quick start

You need **Node.js 22**, **pnpm 10.18**, a local **PostgreSQL** instance (17 recommended), Bash, Python 3, and OpenSSL. Start PostgreSQL first and ensure your local OS account can administer the database through its Unix socket.

### 1. Clone and initialize

```bash
git clone https://github.com/Olsondy/contexta-server.git
cd contexta-server
pnpm install --frozen-lockfile
```

On macOS with Homebrew:

```bash
brew services start postgresql@17
pnpm db:bootstrap
```

On Linux, with PostgreSQL already running and `pg_config` on your `PATH`:

```bash
POSTGRES_BIN="$(pg_config --bindir)" pnpm db:bootstrap
```

The bootstrap creates the database, runs migrations, and generates local configuration. In development you can add a mock content generation provider in the studio, so model API keys are optional for exploring it.

### 2. Create an administrator

```bash
cp deploy/host/admin-bootstrap.env.example .local/admin-bootstrap.env
```

Edit `.local/admin-bootstrap.env` with your own email address and a password of at least 12 characters, then run:

```bash
pnpm admin:bootstrap
```

### 3. Run the studio

In one terminal:

```bash
pnpm dev
```

In a separate terminal:

```bash
pnpm dev:worker
```

Open [http://127.0.0.1:3100/dashboard](http://127.0.0.1:3100/dashboard) and sign in with your administrator account.

For database setup details, see the [local database guide](scripts/db/README.md). Server deployment is described in the [deployment guide](docs/architecture/deployment.md).

## Repository structure

| Path | Purpose |
| --- | --- |
| `src/app/` | Studio pages and Client API routes |
| `src/modules/` | Content operations, domain services, and provider adapters |
| `src/components/` | Studio UI components |
| `src/worker/` | Background job execution |
| `src/db/`, `drizzle/` | PostgreSQL schema and versioned migrations |
| `services/` | Optional, independently running TTS and CLI bridge providers |
| `resources/`, `public/` | Content assets and static resources |
| `scripts/`, `test/` | Development tools and automated tests |
| `deploy/` | Container, reverse proxy and host templates for a single-host deployment |
| `docs/` | Architecture, API contracts, design rules and decision records |

Built with Next.js, React, TypeScript, Tailwind CSS, Base UI, AI SDK, PostgreSQL, Drizzle ORM, and Better Auth.

## License

The source code is licensed under the [MIT License](LICENSE). Third-party components and assets are listed in [Third-party notices](THIRD_PARTY_NOTICES.md).
