# CLI Bridge

The CLI Bridge is an independent Go provider for offline content generation under [ADR 0116](../../docs/decisions/0116-reach-client-only-models-through-a-cli-bridge.md). Each process uses one upstream account. Codex defaults to long-lived app-servers, one per concurrency slot, with a fresh ephemeral thread per generation, and falls back to `codex exec` when the app-server cannot initialize or open a thread. The service listens only on loopback or private IPs and requires the configured bearer token on all three endpoints. The [JSON Schema](contract.json) defines endpoint paths, methods, and request and response bodies.

## Build and verify

From `services/cli-bridge/` with Go 1.27:

```sh
go test ./...
go vet ./...
gofmt -l *.go testdata/fake-codex/*.go
./build.sh
```

The script writes the `windows/amd64`, `linux/amd64`, `linux/arm64`, and `darwin/arm64` executables to `dist/` with `CGO_ENABLED=0`.
The [Bridge workflow](../../.github/workflows/cli-bridge.yml) runs the Go checks and cross-builds when Bridge files or the workflow change.

## Develop the Bridge locally

Install the official Codex CLI. The Codex modes were verified with Codex CLI 0.177.4. Set `CLI_BRIDGE_CODEX_MODE=exec` to use per-call mode explicitly. The active mode appears on health. On Windows, point `CLI_BRIDGE_CODEX_BIN` at the native Codex `.exe` if it is unavailable on PATH. Copy `.env.example` to the Git-ignored `.env.local` and fill in the Bridge token and the comma-separated list of permitted model IDs. The default address is `127.0.0.1:3103` and the default generation concurrency is 1.

- For `cli-login`, choose an absolute, dedicated CLI config directory and supply a display label in `CLI_BRIDGE_UPSTREAM_IDENTITY`. Log into Codex in that directory once using `codex -c 'cli_auth_credentials_store="file"' login` with `CODEX_HOME` set to the dedicated directory. Perform a fresh login with the account the Bridge should use.
- For `api-key`, enter the Responses API base URL and key in the Bridge env file. The Bridge reports the upstream hostname. Codex receives the key through its environment and gets a temporary provider config.

`go run . -env-file .env.local` starts the Bridge directly for development. For daily generation and the post-upgrade file-access probe, follow the [deployment runbook](deploy/README.md).

With the same token in your shell's `CLI_BRIDGE_TOKEN` and a model from `GET /v1/models`:

```sh
curl -fsS -H "Authorization: Bearer ${CLI_BRIDGE_TOKEN}" http://127.0.0.1:3103/health
curl -fsS -H "Authorization: Bearer ${CLI_BRIDGE_TOKEN}" http://127.0.0.1:3103/v1/models
curl -fsS -H "Authorization: Bearer ${CLI_BRIDGE_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data '{"system":"You write concise definitions.","prompt":"Define the word loom in one sentence.","model":"REPLACE_WITH_CONFIGURED_MODEL","timeoutMs":60000,"thinkingMode":"default"}' \
  http://127.0.0.1:3103/v1/generate
```

Health checks verify CLI execution and local account configuration. The first generation verifies upstream acceptance. `thinkingMode: "default"` uses the model's default reasoning effort. `"low"`, `"medium"` and `"high"` set the Codex effort in both modes. `"disabled"` sets it to `none` and requires a model that accepts that value. [Codex configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference)

The Bridge installs the caller's system text using Codex's `model_instructions_file`. For a CLI build without that setting, set `CLI_BRIDGE_CODEX_PROMPT_MODE=wrap` to use `cli-prompt-wrap.codex.v1`. A null `trace.promptWrappingVersion` records direct system placement. [Codex configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference)

## Contract version

Callers that send `Contexta-Bridge-Version: 2` also receive `thinkingLevels` on
health and `usage.reasoningTokens` on generation. Other callers get the version 1
response shape. Every response carries the header, so its absence identifies a
Bridge built before thinking levels. Such a Bridge answers a level with HTTP 400.

## Antigravity CLI

Antigravity model IDs include the thinking level, so this engine answers
`low`, `medium` and `high` with `UNSUPPORTED_THINKING_LEVEL`.

Set `CLI_BRIDGE_ENGINE=agy`, `CLI_BRIDGE_AUTH_MODE=cli-login`,
`CLI_BRIDGE_AGY_HOME` to an absolute dedicated home, and
`CLI_BRIDGE_UPSTREAM_IDENTITY` to an account label. Sign in there before
starting the Bridge. `CLI_BRIDGE_AGY_BIN` can point to the native binary.
The Bridge forwards standard proxy environment variables and serves the model
IDs configured in `CLI_BRIDGE_MODELS`. A fresh health check runs `agy --version`
and `agy models` to verify the CLI and sign-in. Passing results are cached for
up to 60 seconds. An ACP process exit clears its cached result.
Use one Bridge per dedicated Antigravity home.

On macOS, the Bridge launches agy with a process-level sandbox rule that
blocks the native Keychain helper and allows agy's file-based OAuth fallback.
The dedicated home must already contain the file-based login. Sign-in and OAuth
refresh use the same dedicated home. Keep it accessible only to that account.

The default mode is ACP, with one long-lived process per concurrency slot and
one session per call. On Windows, the Bridge stops every ACP process once no
slot has run a generation for 30 seconds and removes conversation databases
and their SQLite sidecars from the dedicated home. It also sweeps those files
at startup and after stopping ACP on shutdown. On other platforms it cleans
each saved conversation by ID after closing the session. ACP can append instructions, so the
Bridge wraps the system and task text in `cli-prompt-wrap.agy.v1`. Health shows
`acp` or `print`. The JSON print fallback starts when ACP initialization is
unavailable or `CLI_BRIDGE_AGY_MODE=print` is configured.
