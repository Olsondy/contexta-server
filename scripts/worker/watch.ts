import 'dotenv/config'
import { type ChildProcess, spawn } from 'node:child_process'
import { readdirSync, statSync, watch } from 'node:fs'
import path from 'node:path'
import pretty from 'pino-pretty'
import { getWorkerEnvironment } from '@/config/worker-env'
import { WORKER_SHUTDOWN_MESSAGE, type WorkerShutdownMessage } from '@/worker/shutdown'

// Explicit paths also observe TypeScript dependencies resolved inside the tsx loader.
// Optional entry/root arguments let the process regression test use an isolated fixture.
const entry = path.resolve(process.argv[2] ?? 'src/worker/index.ts')
const watchRoot = path.resolve(process.argv[3] ?? 'src')
const customRoot = Boolean(process.argv[3])
const sourceDirectories = ['worker', 'config', 'db', 'lib', 'modules']
const shutdownTimeoutMs = getWorkerEnvironment().WORKER_SHUTDOWN_GRACE_MS + 15_000
let child: ChildProcess | undefined
let stopping = false
let restarting = false
let debounce: ReturnType<typeof setTimeout> | undefined
let forceExit: ReturnType<typeof setTimeout> | undefined

// A person reads the terminal; a pipe or file keeps the JSON lines that tools parse.
const terminal = process.stdout.isTTY
  ? pretty({
      colorize: true,
      translateTime: 'SYS:HH:MM:ss',
      ignore: 'pid,hostname,service,environment,instanceId,workerId,jobId',
      singleLine: true,
      destination: 1,
      sync: true,
    })
  : undefined

function log(message: string, detail: Record<string, unknown> = {}) {
  if (terminal) {
    terminal.write(`${JSON.stringify({ level: 30, time: Date.now(), msg: message, ...detail })}\n`)
    return
  }
  console.info(
    JSON.stringify({ service: 'contexta-worker-watch', pid: process.pid, message, ...detail }),
  )
}

function start() {
  restarting = false
  child = spawn(process.execPath, ['--conditions=react-server', '--import', 'tsx', entry], {
    stdio: ['ignore', terminal ? 'pipe' : 'inherit', 'inherit', 'ipc'],
    env: process.env,
  })
  // The formatter outlives each Worker, so a restart keeps using it.
  if (terminal) child.stdout?.pipe(terminal, { end: false })
  log('Worker process started', { childPid: child.pid })
  child.once('error', (error) => log('Worker process error', { message: error.message }))
  child.once('exit', (code, signal) => {
    log('Worker process exited', { code, signal })
    child = undefined
    clearTimeout(forceExit)
    forceExit = undefined
    if (stopping) {
      watcher.close()
      process.exitCode = code ?? 0
    } else if (restarting) {
      start()
    }
  })
}

function stopChild(signal: NodeJS.Signals) {
  if (!child) return
  // Signals are not delivered on Windows: kill() terminates at once, so ask the Worker to drain.
  if (child.connected) {
    const message: WorkerShutdownMessage = { type: WORKER_SHUTDOWN_MESSAGE, reason: signal }
    const target = child
    target.send(message, (error) => {
      if (error) target.kill(signal)
    })
  } else {
    child.kill(signal)
  }
  if (forceExit) return
  forceExit = setTimeout(() => {
    log('Worker exceeded shutdown deadline; force killing', { childPid: child?.pid })
    child?.kill('SIGKILL')
  }, shutdownTimeoutMs)
  forceExit.unref()
}

type SourceState = { kind: 'directory' } | { kind: 'file'; mtimeNs: bigint; size: bigint }

// On Windows a recursive watch also reports last-access and attribute updates as `change`, so a
// tool that only reads source files would restart the Worker. Restarts follow the files' content
// state (modification time and size, creation, deletion) rather than raw watch events.
const sourceStates = new Map<string, SourceState>()

function readSourceState(file: string): SourceState | 'missing' | 'unknown' {
  try {
    const stats = statSync(file, { bigint: true })
    if (stats.isDirectory()) return { kind: 'directory' }
    return { kind: 'file', mtimeNs: stats.mtimeNs, size: stats.size }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unknown'
  }
}

function recordSourceTree(root: string) {
  const state = readSourceState(root)
  if (typeof state === 'string') return
  sourceStates.set(root, state)
  if (state.kind !== 'directory') return
  let entries: string[]
  try {
    entries = readdirSync(root, { recursive: true, encoding: 'utf8' })
  } catch {
    return
  }
  for (const entry of entries) {
    const file = path.join(root, entry)
    const entryState = readSourceState(file)
    if (typeof entryState !== 'string') sourceStates.set(file, entryState)
  }
}

function forgetSourceTree(root: string) {
  for (const file of sourceStates.keys()) {
    if (file === root || file.startsWith(root + path.sep)) sourceStates.delete(file)
  }
}

function sourceChanged(file: string) {
  const previous = sourceStates.get(file)
  const current = readSourceState(file)
  if (current === 'unknown') return true
  if (current === 'missing') {
    if (!previous) return false
    forgetSourceTree(file)
    return true
  }
  if (current.kind === 'directory') {
    // A known directory's own events only repeat entry changes, which arrive for the entries.
    if (previous?.kind === 'directory') return false
    forgetSourceTree(file)
    recordSourceTree(file)
    return true
  }
  if (
    previous?.kind === 'file' &&
    previous.mtimeNs === current.mtimeNs &&
    previous.size === current.size
  )
    return false
  if (previous?.kind === 'directory') forgetSourceTree(file)
  sourceStates.set(file, current)
  return true
}

if (customRoot) recordSourceTree(watchRoot)
else for (const directory of sourceDirectories) recordSourceTree(path.join(watchRoot, directory))

const watcher = watch(watchRoot, { recursive: true }, (_event, filename) => {
  const file = filename?.toString()
  if (!file) return
  const directory = file.split(path.sep)[0]
  if (!customRoot && !sourceDirectories.includes(directory ?? '')) return
  if (!sourceChanged(path.join(watchRoot, file))) return
  clearTimeout(debounce)
  debounce = setTimeout(() => {
    if (stopping || restarting) return
    log('Source changed; draining old Worker before restart', { file })
    if (!child) return start()
    restarting = true
    stopChild('SIGTERM')
  }, 200)
})
watcher.on('error', (error) => {
  log('Source watcher failed', { message: error.message })
  shutdown('SIGTERM')
})

function shutdown(signal: NodeJS.Signals) {
  stopping = true
  clearTimeout(debounce)
  watcher.close()
  stopChild(signal)
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
start()
