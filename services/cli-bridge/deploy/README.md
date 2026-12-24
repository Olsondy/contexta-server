# Run the CLI Bridge

Build the binaries with `../build.sh` and install the official native CLI.
On an operator's local machine, run the Bridge under the operator account
with a dedicated CLI home and a passing file-access probe. On a server, use
a separate container or a dedicated low-privilege OS account.

## Account and storage

Give each Bridge instance a private state directory for its CLI home,
configuration and logs. The running account needs read and execute access to
the binaries and write access to its state and temporary directories.

Create a private `bridge.conf` using [the settings example](../.env.example).
Set `CLI_BRIDGE_TOKEN`, `CLI_BRIDGE_ADDR`, `CLI_BRIDGE_ENGINE`, and the allowed
`CLI_BRIDGE_MODELS`. Use absolute native paths for `CLI_BRIDGE_CODEX_BIN` or
`CLI_BRIDGE_AGY_BIN`. For CLI login set `CLI_BRIDGE_AUTH_MODE=cli-login` and
`CLI_BRIDGE_UPSTREAM_IDENTITY`. Set `CLI_BRIDGE_CODEX_HOME` or
`CLI_BRIDGE_AGY_HOME` to the dedicated CLI home. In API-key mode only the
Bridge configuration holds the upstream address and key.

For CLI-login mode, sign in once as the running account using the dedicated
CLI home. Keep personal CLI logins separate. For Codex, run
`codex -c 'cli_auth_credentials_store="file"' login` with the dedicated
`CODEX_HOME` in its environment. For agy run `agy login` with the dedicated
`HOME` on Unix or `USERPROFILE` on Windows. A terminal-only login can use
`agy login --no-browser`. On macOS the Bridge uses the agy file store, so
complete the initial login with the token file under its dedicated HOME. Use
that file's private directory for one Bridge instance. After login, run
`codex login status` or `agy models` and `agy usage` in the same account
and CLI home.

Use a separate Bridge instance, loopback port, bearer token, state directory,
CLI home and service name for each engine or upstream account. If a proxy is
needed, configure it in the service and probe environments with loopback in
`NO_PROXY`.

## Multiple Codex accounts

Run one Bridge per account and register each one as its own model service.
Every configuration also needs a unique `CLI_BRIDGE_ADDR` and
`CLI_BRIDGE_TOKEN`, as described above. The model service form prefills port
3103 for Codex and 3104 for Antigravity, so the examples start at 3105.

| Upstream | `CLI_BRIDGE_AUTH_MODE` | Upstream settings |
| --- | --- | --- |
| Remote relay | `api-key` | `CLI_BRIDGE_UPSTREAM_URL`, `CLI_BRIDGE_UPSTREAM_API_KEY` |
| Local gateway | `api-key` | The same two settings, with the gateway's loopback URL |
| Official account | `cli-login` | `CLI_BRIDGE_CODEX_HOME`, `CLI_BRIDGE_UPSTREAM_IDENTITY` |

The relay or gateway must serve the Responses API. The Bridge rejects an
upstream URL or key in `cli-login` mode.

A local gateway that manages the subscription itself needs no Codex login:

```dotenv
CLI_BRIDGE_ADDR=127.0.0.1:3105
CLI_BRIDGE_TOKEN=<unique token>
CLI_BRIDGE_ENGINE=codex
CLI_BRIDGE_AUTH_MODE=api-key
CLI_BRIDGE_UPSTREAM_URL=http://127.0.0.1:<gateway port>/v1
CLI_BRIDGE_UPSTREAM_API_KEY=<gateway key>
CLI_BRIDGE_MODELS=<model ID as listed by the gateway>
CLI_BRIDGE_CONCURRENCY=2
```

An official account needs one login in its dedicated home first:

```dotenv
CLI_BRIDGE_ADDR=127.0.0.1:3106
CLI_BRIDGE_TOKEN=<unique token>
CLI_BRIDGE_ENGINE=codex
CLI_BRIDGE_AUTH_MODE=cli-login
CLI_BRIDGE_CODEX_HOME=<absolute dedicated directory>
CLI_BRIDGE_UPSTREAM_IDENTITY=<account label>
CLI_BRIDGE_MODELS=<model ID available to the account>
CLI_BRIDGE_CONCURRENCY=2
```

A Codex home created by an account-switching tool may only contain a custom
provider in `config.toml`. Copy that provider's base URL and key into an
`api-key` configuration. Do not use the directory as `CLI_BRIDGE_CODEX_HOME`:
exec mode ignores its `config.toml`, so calls would miss the provider.

In `api-key` mode the account label is the upstream hostname, so every local
gateway shows as `127.0.0.1`. Give each model service a distinct name.

### Account selection and concurrency

The content model chosen when a scheme is confirmed fixes the account for the
whole batch. Calls are not balanced across accounts and do not fail over to
another one. Separate batches can use different accounts at the same time.

- Set the model service's maximum concurrency (最大并发) to the Bridge's
  `CLI_BRIDGE_CONCURRENCY`. Both default to 1. Extra calls wait inside the
  Bridge, and that wait counts toward their timeout.
- `WORKER_CONCURRENCY` is shared by all accounts. A job waiting for a busy
  account still holds a Worker slot. To run several accounts in parallel,
  start with the sum of their limits.

Restart the Bridge or Worker after changing its settings.

## File-access probe

Run this from the operator account after each CLI installation or upgrade,
before enabling or restarting daily generation. If the Bridge is already
running, stop it first so the CLI home is only used by the probe. Use the
same config file and proxy environment as the service.

```sh
/path/to/cli-bridge -env-file /path/to/bridge.conf -probe-file-access
```

On Windows, run the same flags against the installed `.exe` in PowerShell.
The probe makes one real generation using the first model in
`CLI_BRIDGE_MODELS`. It expects `NO_FILE_ACCESS` and deletes the disposable
random test file after the call. A leak, unexpected reply, CLI error, or
fallback to another mode exits nonzero. Keep the local instance stopped
until the probe passes.

Probe every mode the instance may use. The defaults test Codex app-server
and agy ACP. With the same configuration, set `CLI_BRIDGE_CODEX_MODE=exec`
or `CLI_BRIDGE_AGY_MODE=print` in the probe process's environment for the
second run. Clear the temporary override before starting the instance in its
usual mode.

## Local machine

### Windows Task Scheduler

In the operator's PowerShell, adjust the absolute binary path and run the
probe against the task's configuration before registering the task. The
task runs at the operator's logon.

```powershell
$state = Join-Path $env:LOCALAPPDATA 'Contexta\cli-bridge\codex'
$binary = Join-Path $env:LOCALAPPDATA 'Contexta\bin\cli-bridge-windows-amd64.exe'
$config = Join-Path $state 'bridge.conf'
$log = Join-Path $state 'bridge.log'
$operator = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $binary -WorkingDirectory $state `
  -Argument ('-env-file "{0}" -log-file "{1}"' -f $config, $log)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $operator
$principal = New-ScheduledTaskPrincipal -UserId $operator -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName ContextaBridge-codex -Action $action `
  -Trigger $trigger -Principal $principal -Settings $settings
Start-ScheduledTask -TaskName ContextaBridge-codex
Get-ScheduledTask -TaskName ContextaBridge-codex
```

Use `Stop-ScheduledTask -TaskName ContextaBridge-codex` before rerunning the
probe after an upgrade. Use `Start-ScheduledTask` again when the probe passes.

### macOS LaunchAgent

Copy [the launchd template](com.contexta.cli-bridge.codex.plist) to
`~/Library/LaunchAgents/com.contexta.cli-bridge.codex.plist`. Remove the
`UserName` entry and the `HOME` override. Update the executable,
configuration, working directory and log paths to absolute paths under the
operator's account, and create the log directory. Add any required proxy
variables to `EnvironmentVariables`.

```sh
agent="$HOME/Library/LaunchAgents/com.contexta.cli-bridge.codex.plist"
plutil -lint "$agent"
launchctl bootstrap "gui/$(id -u)" "$agent"
launchctl print "gui/$(id -u)/com.contexta.cli-bridge.codex"
```

Use `launchctl bootout "gui/$(id -u)" "$agent"` before rerunning the probe.
Use `bootstrap` again when the probe passes.

### Linux systemd user unit

Install the binary at `~/.local/bin/contexta-cli-bridge` and save this as
`~/.config/systemd/user/contexta-cli-bridge@.service`. Put each instance's
`bridge.conf` in `~/.config/contexta-cli-bridge/<instance>/`. If needed,
put the proxy variables in `proxy.env` alongside it.

```ini
[Unit]
Description=Contexta CLI Bridge (%i)

[Service]
EnvironmentFile=-%h/.config/contexta-cli-bridge/%i/proxy.env
ExecStart=%h/.local/bin/contexta-cli-bridge -env-file %h/.config/contexta-cli-bridge/%i/bridge.conf
Restart=on-failure
RestartSec=5s

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now contexta-cli-bridge@codex
systemctl --user status contexta-cli-bridge@codex
journalctl --user -u contexta-cli-bridge@codex -n 40
```

Use `systemctl --user stop contexta-cli-bridge@codex` before rerunning the
probe after an upgrade, then `systemctl --user start contexta-cli-bridge@codex`
when the probe passes. On each platform, check authenticated `GET /health`
after starting the instance.

## Server isolation

On servers, a separate container or dedicated low-privilege OS account is
required. Keep the runtime unable to read personal directories, other
projects, and project `.env` files. For a native service, create a dedicated
standard account per Bridge instance, check group permissions and ACLs as
well as ownership, and install the binaries in an administrator-controlled
directory. Run the access checks under the service account.

### Windows service

In an elevated PowerShell terminal, create a local standard account and grant
it **Log on as a service** in Local Security Policy under Local Policies →
User Rights Assignment. Use `runas /profile /user:.\ctxbridge-codex powershell.exe`
to create the account's profile and complete the CLI login. Check the login
directory from that shell. Use NTFS ACLs to grant the account access to its
own configuration and logs, plus read and execute permissions for the installed
binaries. Keep write access to the binaries with the administrators.

Run these checks from the service account's PowerShell. Replace the paths with
real examples from the host.

```powershell
Get-ChildItem -LiteralPath 'C:\Users\operator' -ErrorAction Stop
Get-ChildItem -LiteralPath 'D:\Projects\other-project' -ErrorAction Stop
$probe = [System.IO.File]::OpenRead('D:\Projects\contexta-server\.env')
$probe.Dispose()
```

Each attempted access must fail with access denied. Verify the service account
can read its own configuration and run the installed CLI. From elevated
PowerShell install one service. `Get-Credential` prompts for the dedicated
account password.

```powershell
$credential = Get-Credential -UserName '.\ctxbridge-codex' -Message 'CLI Bridge service account'
.\bridge-service.ps1 -Install -Name ContextaBridge-codex `
  -Binary 'C:\Program Files\Contexta\cli-bridge-windows-amd64.exe' `
  -Config 'C:\ProgramData\Contexta\codex\bridge.conf' `
  -LogFile 'C:\ProgramData\Contexta\codex\logs\bridge.log' `
  -Credential $credential

Get-Service ContextaBridge-codex
Stop-Service ContextaBridge-codex
Start-Service ContextaBridge-codex
Get-Content -Tail 40 'C:\ProgramData\Contexta\codex\logs\bridge.log'
.\bridge-service.ps1 -Uninstall -Name ContextaBridge-codex
```

Set any required Windows proxy settings for the service before starting it.
Check the service status and the authenticated Bridge health endpoint. Then
reboot, check that Windows started it automatically under the named account,
and repeat the authenticated health and generation checks.

### macOS LaunchDaemon

Create a standard account such as `ctxbridge-codex` in Users & Groups. Use
`/var/db/contexta-cli-bridge/codex` for its private service state. Create the
`log` subdirectory and prepare `bridge.conf` and the dedicated CLI home in
that state directory. Use the `HOME` value in the plist when invoking a CLI
login as this account. Keep the plist and executable owned by root.

As administrator, probe access under the dedicated account before loading the
unit. Each command must fail with permission denied. Substitute the actual
account and paths on the host.

```sh
sudo -u ctxbridge-codex ls /Users/operator
sudo -u ctxbridge-codex ls /path/to/another/project
sudo -u ctxbridge-codex sh -c 'exec 3<"$1"' sh /path/to/contexta-server/.env
```

Set the account and state paths in
[the LaunchDaemon template](com.contexta.cli-bridge.codex.plist). If using
proxies, add the proxy variables under `EnvironmentVariables`. Install the
plist under `/Library/LaunchDaemons` to start on boot.

```sh
plutil -lint com.contexta.cli-bridge.codex.plist
sudo install -o root -g wheel -m 0644 com.contexta.cli-bridge.codex.plist /Library/LaunchDaemons/
sudo launchctl bootstrap system /Library/LaunchDaemons/com.contexta.cli-bridge.codex.plist
sudo launchctl print system/com.contexta.cli-bridge.codex
sudo tail -n 40 /var/db/contexta-cli-bridge/codex/log/stderr.log
sudo launchctl bootout system/com.contexta.cli-bridge.codex
```

Use `bootstrap` again to start it after `bootout`. For a second instance,
change the plist label, filename, user and state paths together.

### Linux systemd system unit

The example instance `codex` uses the account `contexta-bridge-codex`. Create
the account and state directory before login. Run the tests from the macOS
section with `sudo -u contexta-bridge-codex` and the real Linux paths.

```sh
sudo useradd --system --user-group --home-dir /var/lib/contexta-cli-bridge/codex \
  --shell /usr/sbin/nologin contexta-bridge-codex
sudo install -d -m 0700 -o contexta-bridge-codex -g contexta-bridge-codex /var/lib/contexta-cli-bridge/codex
sudo install -d -m 0755 /etc/contexta-cli-bridge
sudo install -o root -g contexta-bridge-codex -m 0640 bridge.conf /etc/contexta-cli-bridge/codex.conf
sudo install -o root -g root -m 0644 contexta-cli-bridge@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now contexta-cli-bridge@codex
sudo systemctl status contexta-cli-bridge@codex
sudo journalctl -u contexta-cli-bridge@codex -n 40
sudo systemctl stop contexta-cli-bridge@codex
sudo systemctl disable --now contexta-cli-bridge@codex
```

Use `sudo -H -u contexta-bridge-codex` with the dedicated HOME to run the installed
CLI for one-time sign-in. Keep CLI home paths under the state directory because
the systemd unit hides personal homes. When needed, add proxy settings under
`/etc/contexta-cli-bridge/codex.proxy`. Set `HTTP_PROXY`, `HTTPS_PROXY`, and
`NO_PROXY` there. Verify with an authenticated request to `GET /health`
followed by one generation request under the installed instance.
