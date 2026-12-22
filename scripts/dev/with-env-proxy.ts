import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { parse } from 'dotenv'

// Node reads NODE_USE_ENV_PROXY only when a process starts, so a proxy written in .env and loaded
// later by Next or the Worker never applies. This launcher sets the proxy before the command
// starts; every Node process it spawns then sends outbound HTTP(S) through it.
const proxyKeys = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy']
const command = process.argv.slice(2)
if (command.length === 0) {
  console.error('Usage: node --import tsx scripts/dev/with-env-proxy.ts <command...>')
  process.exit(2)
}

// Same precedence as Next: the shell wins, then .env.local, then .env.
const files = ['.env.local', '.env'].filter((file) => existsSync(file))
const fromFiles = Object.assign({}, ...files.reverse().map((file) => parse(readFileSync(file))))
const env: NodeJS.ProcessEnv = { ...process.env }
// An empty shell value counts as unset, so it cannot hide the proxy in the files.
for (const key of proxyKeys) env[key] ||= fromFiles[key]
if (!env.HTTPS_PROXY && !env.HTTP_PROXY && !env.https_proxy && !env.http_proxy) {
  console.error('Set HTTPS_PROXY (and optionally NO_PROXY) in .env or .env.local first.')
  process.exit(1)
}
env.NODE_USE_ENV_PROXY = '1'

// The command comes from package.json, never from user input; a shell resolves pnpm.cmd on Windows.
const child = spawn(command.join(' '), { stdio: 'inherit', env, shell: true })
child.once('error', (error) => {
  console.error(`Failed to start ${command[0]}: ${error.message}`)
  process.exit(1)
})
child.once('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
