import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { archiveSha256, readContentMigrationArchive } from './archive'
import { migrationRequestSchema } from './request'

const usage = `Usage:
  pnpm content:import --env <staging|production> --admin-email <email>
    [--package <archive.ctxa> | --source-env staging] [--dry-run] [--audio-only]
    [--wordbook <code>]... [--word <lemma>]... [--status <draft|in_review|approved>]...
    [--include-drafts] [--skip-audio] [--skip-missing-audio] [--slot <slotKey>]...
    [--force-word <lemma>]... [--ssh-host contexta-server]
  pnpm content:import --env <env> --job <uuid> --action <status|report> [--out report.json]

Without --package, exports the local selection then uploads it. --source-env staging promotes
on the server to production. Content goes on top only of target revisions the source already
went through; words the target changed are skipped and reported, unless named by --force-word.
Matching audio is filled or replaced as needed. --audio-only updates existing audio slots and
word pronunciations. Each wordbook commits separately.
Returns a job ID immediately; status/report reconnect independently.`
const { values } = parseArgs({
  options: {
    env: { type: 'string' },
    package: { type: 'string' },
    'admin-email': { type: 'string' },
    'audio-only': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    'source-env': { type: 'string' },
    'ssh-host': { type: 'string', default: 'contexta-server' },
    wordbook: { type: 'string', multiple: true },
    word: { type: 'string', multiple: true },
    status: { type: 'string', multiple: true },
    'include-drafts': { type: 'boolean', default: false },
    'skip-audio': { type: 'boolean', default: false },
    'skip-missing-audio': { type: 'boolean', default: false },
    slot: { type: 'string', multiple: true },
    'force-word': { type: 'string', multiple: true },
    job: { type: 'string' },
    action: { type: 'string', default: 'start' },
    out: { type: 'string' },
    help: { type: 'boolean', default: false },
  },
})
const exec = promisify(execFile)
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
async function run(command: string, args: string[]) {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)),
    )
  })
}
async function main() {
  if (values.help) {
    console.log(usage)
    return
  }
  const env = values.env
  if (env !== 'staging' && env !== 'production') throw new Error(usage)
  const host = values['ssh-host']
  if (!/^[a-zA-Z0-9_.@-]+$/u.test(host) || host.startsWith('-')) throw new Error('Invalid SSH host')
  async function remote(action: string, job: string, mode = 'import') {
    const command = [
      'sudo',
      '-n',
      '-iu',
      'contexta',
      '/opt/contexta/deploy/scripts/deploy/run-content-migration.sh',
      action,
      env as string,
      job,
      mode,
    ]
    return (
      await exec('ssh', [host, command.map(quote).join(' ')], { maxBuffer: 32 * 1024 * 1024 })
    ).stdout
  }
  if (values.action !== 'start') {
    if (
      !['status', 'report'].includes(values.action) ||
      !values.job ||
      !/^[a-f0-9-]{36}$/u.test(values.job)
    )
      throw new Error(usage)
    const result = await remote(values.action, values.job)
    if (values.out) await writeFile(resolve(values.out), result, { mode: 0o600 })
    else process.stdout.write(result)
    return
  }
  if (
    values['source-env'] &&
    (values['source-env'] !== 'staging' || env !== 'production' || values.package)
  )
    throw new Error('--source-env staging requires --env production and no --package')
  const statuses = values.status?.length ? values.status : ['in_review', 'approved']
  const request = migrationRequestSchema.parse({
    adminEmail: values['admin-email'],
    dryRun: values['dry-run'],
    audioOnly: values['audio-only'],
    sourceEnv: values['source-env'],
    wordbookCodes: values.wordbook,
    lemmas: values.word,
    statuses: [...new Set([...statuses, ...(values['include-drafts'] ? ['draft'] : [])])],
    skipAudio: values['skip-audio'],
    skipMissingAudio: values['skip-missing-audio'],
    audioSlots: values.slot?.length ? [...new Set(values.slot)] : undefined,
    forceWords: values['force-word'],
  })
  const job = values.job ?? randomUUID()
  if (!/^[a-f0-9-]{36}$/u.test(job)) throw new Error('Invalid job ID')
  console.log(JSON.stringify({ jobId: job, environment: env }))
  const temporary = await mkdtemp(join(tmpdir(), 'contexta-content-transfer-'))
  try {
    const requestFile = join(temporary, 'request.json')
    await writeFile(requestFile, JSON.stringify(request), { mode: 0o644 })
    let archive: string | undefined
    let checksum: string | undefined
    if (!request.sourceEnv) {
      archive = values.package ? resolve(values.package) : join(temporary, 'package.ctxa')
      if (!values.package) {
        const args = ['content:export', '--out', archive]
        for (const book of request.wordbookCodes ?? []) args.push('--wordbook', book)
        for (const word of request.lemmas ?? []) args.push('--word', word)
        for (const status of request.statuses ?? []) args.push('--status', status)
        if (request.skipAudio) args.push('--skip-audio')
        if (request.skipMissingAudio) args.push('--skip-missing-audio')
        for (const slot of request.audioSlots ?? []) args.push('--slot', slot)
        await run('pnpm', args)
      }
      checksum = `${archive}.sha256`
      const expected = await readFile(checksum, 'utf8').catch(
        async (error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT' || !values.package || !archive) throw error
          await readContentMigrationArchive(archive)
          checksum = join(temporary, 'package.ctxa.sha256')
          await writeFile(checksum, `${await archiveSha256(archive)}\n`, { mode: 0o644 })
          return null
        },
      )
      if (expected !== null && (await archiveSha256(archive)) !== expected.trim())
        throw new Error('Local archive SHA-256 mismatch')
    }
    await remote('prepare', job)
    const destination = `${host}:/srv/contexta/incoming/${env}/${job}/`
    const rsync = ['--partial', '--chmod=Fu=rw,go=r', '--rsync-path=sudo -n -u contexta rsync']
    await run('rsync', [...rsync, requestFile, destination])
    if (archive && checksum) {
      await run('rsync', [...rsync, archive, `${destination}package.ctxa`])
      await run('rsync', [...rsync, checksum, `${destination}package.ctxa.sha256`])
    }
    // Emit the reconnect handle before triggering: even a lost SSH reply remains recoverable.
    process.stdout.write(await remote('start', job, request.sourceEnv ? 'promote' : 'import'))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Content migration failed')
  process.exitCode = 1
})
