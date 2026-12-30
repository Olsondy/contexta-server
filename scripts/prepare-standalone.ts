import { access, cp, mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

const projectRoot = process.cwd()
const standaloneRoot = path.join(projectRoot, '.next', 'standalone')

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function replaceDirectory(source: string, destination: string): Promise<void> {
  if (!(await pathExists(source))) {
    throw new Error(`Standalone asset source does not exist: ${source}`)
  }

  await rm(destination, { recursive: true, force: true })
  await mkdir(path.dirname(destination), { recursive: true })
  await cp(source, destination, { recursive: true })
}

function isEnvironmentFile(filename: string): boolean {
  return filename === '.env' || filename.startsWith('.env.')
}

async function removeEnvironmentFiles(root: string): Promise<string[]> {
  const removed: string[] = []

  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name)

      if (isEnvironmentFile(entry.name)) {
        await rm(target, { recursive: entry.isDirectory(), force: true })
        removed.push(path.relative(root, target))
        continue
      }

      if (entry.isDirectory()) {
        await visit(target)
      }
    }
  }

  await visit(root)
  return removed
}

async function findEnvironmentFiles(root: string): Promise<string[]> {
  const matches: string[] = []

  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name)

      if (isEnvironmentFile(entry.name)) {
        matches.push(path.relative(root, target))
      } else if (entry.isDirectory()) {
        await visit(target)
      }
    }
  }

  await visit(root)
  return matches
}

if (!(await pathExists(standaloneRoot))) {
  throw new Error('Next.js standalone output does not exist. Run next build first.')
}

await replaceDirectory(
  path.join(projectRoot, '.next', 'static'),
  path.join(standaloneRoot, '.next', 'static'),
)

await replaceDirectory(
  path.join(projectRoot, 'dist', 'content-transfer'),
  path.join(standaloneRoot, 'dist', 'content-transfer'),
)

const publicSource = path.join(projectRoot, 'public')
if (await pathExists(publicSource)) {
  await replaceDirectory(publicSource, path.join(standaloneRoot, 'public'))
}

const removedEnvironmentFiles = await removeEnvironmentFiles(standaloneRoot)
const remainingEnvironmentFiles = await findEnvironmentFiles(standaloneRoot)

if (remainingEnvironmentFiles.length > 0) {
  throw new Error(
    `Standalone output contains forbidden environment files: ${remainingEnvironmentFiles.join(', ')}`,
  )
}

if (removedEnvironmentFiles.length > 0) {
  console.warn(
    `Removed forbidden environment files from standalone output: ${removedEnvironmentFiles.join(', ')}`,
  )
}

console.info('Next.js standalone assets prepared without environment files')
