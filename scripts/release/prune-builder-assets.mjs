import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { lstat, readdir, realpath, unlink } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const versionPattern = /^v[0-9]+\.[0-9]+\.[0-9]+(?:[-.][0-9A-Za-z.-]+)?$/
const suffixes = ['.tar.gz', '-build.tar.gz', '-image.tar.gz', '.sha256', '.manifest']
const prefix = 'contexta-server-'

function pathsFor(root, version) {
  return suffixes.map((suffix) => path.join(root, `${prefix}${version}${suffix}`))
}

async function regularFiles(paths) {
  try {
    const stats = await Promise.all(paths.map((file) => lstat(file)))
    return stats.every((stat) => stat.isFile() && !stat.isSymbolicLink()) ? stats : null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return `sha256:${hash.digest('hex')}`
}

function githubRelease(version) {
  const endpoint = `repos/Olsondy/contexta-server/releases/tags/${version}`
  let result
  try {
    result = execFileSync('gh', ['api', endpoint], { encoding: 'utf8', timeout: 30000 })
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    result = execFileSync('gh.exe', ['api', endpoint], { encoding: 'utf8', timeout: 30000 })
  }
  return JSON.parse(result)
}

export async function pruneAssets(directory, currentVersion, getRelease = githubRelease) {
  if (!versionPattern.test(currentVersion)) throw new Error('Invalid current release version')
  const root = await realpath(directory)
  if (!(await regularFiles(pathsFor(root, currentVersion)))) {
    throw new Error('Current release assets are incomplete; no assets were removed')
  }
  const names = await readdir(root)
  const histories = []
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.manifest')) continue
    const version = name.slice(prefix.length, -'.manifest'.length)
    if (!versionPattern.test(version) || version === currentVersion) continue
    const files = pathsFor(root, version)
    const stats = await regularFiles(files)
    if (stats) histories.push({ version, files, stats, time: stats[4].mtimeMs })
  }
  histories.sort((a, b) => b.time - a.time || a.version.localeCompare(b.version))
  const retained = histories.shift()
  const removed = []
  const preserved = []
  for (const history of histories) {
    try {
      const release = await getRelease(history.version)
      if (release.draft || release.tag_name !== history.version || !Array.isArray(release.assets)) {
        throw new Error('Release is unavailable or unpublished')
      }
      for (const file of history.files) {
        const asset = release.assets.find((item) => item.name === path.basename(file))
        if (asset?.state !== 'uploaded' || asset.digest !== (await sha256(file))) {
          throw new Error('Uploaded release assets do not match')
        }
      }
      const latest = await regularFiles(history.files)
      if (
        !latest ||
        latest.some(
          (stat, index) =>
            stat.ino !== history.stats[index].ino ||
            stat.size !== history.stats[index].size ||
            stat.mtimeMs !== history.stats[index].mtimeMs,
        )
      ) {
        throw new Error('Local release assets changed during verification')
      }
      for (const file of history.files) await unlink(file)
      removed.push(history.version)
    } catch (error) {
      preserved.push({ version: history.version, reason: error.message })
    }
  }
  return { retained: retained?.version, removed, preserved }
}

async function main() {
  if (process.argv.length !== 4) {
    throw new Error('Usage: node prune-builder-assets.mjs <release-directory> <current-version>')
  }
  if (
    existsSync('/etc/contexta/staging/release.env') ||
    existsSync('/etc/contexta/production/release.env')
  ) {
    throw new Error('Builder asset cleanup must not run on a deployment host')
  }
  const result = await pruneAssets(process.argv[2], process.argv[3])
  console.log(
    `Keeping current release ${process.argv[3]} and previous release ${result.retained ?? '(none)'}`,
  )
  for (const version of result.removed) console.log(`Removed verified local assets for ${version}`)
  for (const item of result.preserved) {
    console.warn(`Keeping ${item.version}: ${item.reason}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
