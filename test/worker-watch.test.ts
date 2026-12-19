import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

it('asks a watched Worker to drain over IPC and waits for active work before replacing it', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'contexta-worker-watch-'))
  const entry = path.join(directory, 'worker.mts')
  const dependency = path.join(directory, 'version.ts')
  const shutdownUrl = pathToFileURL(path.resolve('src/worker/shutdown.ts')).href
  await writeFile(dependency, 'export const version = 1\n')
  await writeFile(
    entry,
    `
    import { version } from './version.ts'
    import { createWorkerShutdown, workerShutdownReason } from ${JSON.stringify(shutdownUrl)}
    const shutdown = createWorkerShutdown({ graceMs: 15000, onInterrupt() {} })
    const keepAlive = setInterval(() => {}, 1000)
    let stopping = false
    process.channel?.unref()
    // Only the IPC request is handled: Windows never delivers SIGTERM to a Worker.
    process.on('message', (message) => {
      const reason = workerShutdownReason(message)
      if (!reason) return
      shutdown.request(reason)
      if (stopping) return
      stopping = true
      setTimeout(() => {
        console.log('drained:' + version + ':' + shutdown.executionSignal.aborted)
        clearInterval(keepAlive)
        shutdown.dispose()
      }, version === 1 ? 6000 : 10)
    })
    console.log('ready:' + version)
  `,
  )
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'scripts/worker/watch.ts', entry, directory],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let output = ''
  child.stdout.on('data', (data) => {
    output += data.toString()
  })
  child.stderr.on('data', (data) => {
    output += data.toString()
  })
  const exited = once(child, 'exit')
  try {
    await expect.poll(() => output, { timeout: 10_000 }).toContain('ready:1')
    await writeFile(dependency, 'export const version = 2\n')
    await expect
      .poll(() => output, { timeout: 5_000 })
      .toContain('Source changed; draining old Worker')
    await writeFile(dependency, 'export const version = 3\n')
    await expect.poll(() => output, { timeout: 15_000 }).toContain('ready:3')
    expect(output).toContain('drained:1:false')
    expect(output.indexOf('drained:1:false')).toBeLessThan(output.indexOf('ready:3'))
  } finally {
    child.kill('SIGTERM')
    const fallback = setTimeout(() => child.kill('SIGKILL'), 10_000)
    await exited
    clearTimeout(fallback)
    await rm(directory, { recursive: true, force: true })
  }
}, 40_000)

describe('restarts only for source content changes', () => {
  async function startWatcher() {
    const directory = await mkdtemp(path.join(tmpdir(), 'contexta-worker-watch-'))
    const entry = path.join(directory, 'worker.mts')
    const dependency = path.join(directory, 'version.ts')
    await writeFile(dependency, 'export const version = 1\n')
    // A whole-second time survives a utimes round trip, so the test can keep it unchanged.
    const settled = new Date(Math.floor(Date.now() / 1000) * 1000 - 10_000)
    await utimes(dependency, settled, settled)
    await mkdir(path.join(directory, 'nested'))
    await writeFile(
      entry,
      `
      import { version } from './version.ts'
      const keepAlive = setInterval(() => {}, 1000)
      process.channel?.unref()
      process.on('message', () => clearInterval(keepAlive))
      console.log('ready:' + version)
    `,
    )
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'scripts/worker/watch.ts', entry, directory],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let output = ''
    child.stdout.on('data', (data) => {
      output += data.toString()
    })
    child.stderr.on('data', (data) => {
      output += data.toString()
    })
    const exited = once(child, 'exit')
    const restarts = () => output.split('Source changed; draining old Worker').length - 1
    const starts = () => output.split('Worker process started').length - 1
    await expect.poll(() => output, { timeout: 10_000 }).toContain('ready:1')
    return {
      directory,
      dependency,
      output: () => output,
      restarts,
      starts,
      async stop() {
        child.kill('SIGTERM')
        const fallback = setTimeout(() => child.kill('SIGKILL'), 10_000)
        await exited
        clearTimeout(fallback)
        await rm(directory, { recursive: true, force: true })
      },
    }
  }

  it('ignores access-time-only updates and still restarts on a later edit', async () => {
    const watcher = await startWatcher()
    try {
      const { mtime } = await stat(watcher.dependency)
      // What a plain read reports on Windows with last-access updates enabled.
      await utimes(watcher.dependency, new Date(), mtime)
      // Listing a directory updates its last-access time the same way.
      const nested = path.join(watcher.directory, 'nested')
      await utimes(nested, new Date(), (await stat(nested)).mtime)
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      expect(watcher.restarts()).toBe(0)
      expect(watcher.starts()).toBe(1)

      await writeFile(watcher.dependency, 'export const version = 2\n')
      await expect.poll(() => watcher.output(), { timeout: 15_000 }).toContain('ready:2')
      expect(watcher.restarts()).toBe(1)
    } finally {
      await watcher.stop()
    }
  }, 40_000)

  it('restarts when a source file is created or deleted', async () => {
    const watcher = await startWatcher()
    try {
      const added = path.join(watcher.directory, 'added.ts')
      await writeFile(added, 'export const added = true\n')
      await expect.poll(() => watcher.starts(), { timeout: 15_000 }).toBe(2)

      await unlink(added)
      await expect.poll(() => watcher.starts(), { timeout: 15_000 }).toBe(3)
      expect(watcher.restarts()).toBe(2)
    } finally {
      await watcher.stop()
    }
  }, 40_000)
})
