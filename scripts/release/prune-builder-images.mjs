import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const source = 'https://github.com/Olsondy/contexta-server'
const releaseName = /^localhost\/contexta-server:v\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?$/

export function selectImages(images, currentId) {
  const current = currentId.replace(/^sha256:/, '')
  if (!/^[a-f0-9]{64}$/.test(current)) throw new Error('Invalid current image ID')
  const groups = new Map()
  for (const image of images) {
    const group = groups.get(image.Id) ?? []
    group.push(image)
    groups.set(image.Id, group)
  }
  const eligible = [...groups.values()]
    .filter((group) =>
      group.every(
        (image) =>
          /^[a-f0-9]{64}$/.test(image.Id) &&
          image.Labels?.['org.opencontainers.image.source'] === source &&
          Array.isArray(image.Names) &&
          image.Names.length > 0 &&
          image.Names.every((name) => releaseName.test(name)) &&
          Number.isFinite(image.Created),
      ),
    )
    .map((group) => ({
      ...group[0],
      Containers: group.every((image) => image.Containers === 0) ? 0 : 1,
    }))
  if (!eligible.some((image) => image.Id === current)) {
    throw new Error('Current release image is missing or does not have the expected identity')
  }
  const history = eligible
    .filter((image) => image.Id !== current)
    .sort((a, b) => b.Created - a.Created || a.Id.localeCompare(b.Id))
  const retained = history[0]
  return {
    current,
    retained: retained?.Id,
    remove: history.slice(1).filter((image) => image.Containers === 0),
    inUse: history.slice(1).filter((image) => image.Containers !== 0),
  }
}

function main() {
  if (process.argv.length !== 3) {
    throw new Error('Usage: node prune-builder-images.mjs <current-image-id>')
  }
  if (
    existsSync('/etc/contexta/staging/release.env') ||
    existsSync('/etc/contexta/production/release.env')
  ) {
    throw new Error('Builder image cleanup must not run on a deployment host')
  }
  const images = JSON.parse(
    execFileSync(
      'podman',
      ['images', '--filter', `label=org.opencontainers.image.source=${source}`, '--format', 'json'],
      { encoding: 'utf8' },
    ),
  )
  const plan = selectImages(images, process.argv[2])
  console.log(
    `Keeping current image ${plan.current} and previous image ${plan.retained ?? '(none)'}`,
  )
  for (const image of plan.inUse) console.warn(`Keeping image used by a container: ${image.Id}`)
  let failed = false
  for (const image of plan.remove) {
    try {
      execFileSync('podman', ['image', 'rm', `sha256:${image.Id}`], { stdio: 'inherit' })
    } catch {
      failed = true
      console.error(`Could not remove image ${image.Id}`)
    }
  }
  if (failed) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
