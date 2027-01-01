import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const imageId = (patch: number) => patch.toString(16).padStart(64, '0')
const directory = (patch: number) => `v0.1.${patch}-${patch.toString(16).padStart(40, '0')}`

// flock is Linux-only, as in the deployment lock tests.
describe.skipIf(process.platform !== 'linux')('pruning old releases', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'prune-releases-test-'))
    for (const path of [
      'bin',
      'state',
      'incoming/staging/job',
      'releases',
      'config/staging',
      'config/production',
    ])
      await mkdir(join(root, path), { recursive: true })
    await writeFile(join(root, 'removed'), '')
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  async function install(patches: number[]) {
    // Podman prints bare IDs, while the release metadata carries the sha256: form.
    await writeFile(
      join(root, 'bin/podman'),
      `#!/usr/bin/env bash
set -euo pipefail
case "$1 \${2:-}" in
  "images "*) printf '%s\\n' ${patches.map(imageId).join(' ')} ;;
  "image inspect") if [[ "$4" == *version* ]]; then echo "v0.1.$((16#\${5: -8}))"; else echo "$5"; fi ;;
  "image rm") echo "$3" >> "$REMOVED" ;;
  *) exit 64 ;;
esac
`,
    )
    await chmod(join(root, 'bin/podman'), 0o755)
    for (const patch of patches) {
      await writeFile(join(root, `incoming/contexta-server-v0.1.${patch}-image.tar.gz`), '')
      await writeFile(join(root, `incoming/contexta-server-v0.1.${patch}.manifest`), '')
      await mkdir(join(root, 'releases', directory(patch)))
    }
  }

  const point = (file: string, patch: number) =>
    writeFile(
      join(root, 'config', `${file}.env`),
      `CONTEXTA_APPLICATION_IMAGE=sha256:${imageId(patch)}\nCONTEXTA_APPLICATION_VERSION=v0.1.${patch}\n`,
    )

  const prune = () =>
    execFileSync(
      'bash',
      [resolve('scripts/deploy/prune-application-images.sh'), '--confirm-prune'],
      {
        encoding: 'utf8',
        stdio: 'pipe',
        env: {
          ...process.env,
          PATH: `${join(root, 'bin')}${delimiter}${process.env.PATH}`,
          CONTEXTA_STATE_ROOT: root,
          CONTEXTA_CONFIG_ROOT: join(root, 'config'),
          REMOVED: join(root, 'removed'),
        },
      },
    )

  const removedImages = async () =>
    (await readFile(join(root, 'removed'), 'utf8')).split('\n').filter(Boolean).sort()
  const releases = async () => (await readdir(join(root, 'releases'))).sort()

  it('keeps what runs, one previous release and a release not deployed yet', async () => {
    await install([8, 9, 10, 11, 12])
    await writeFile(join(root, 'incoming/notes.txt'), '')
    await point('staging/release', 11)
    await point('staging/previous', 10)
    await point('production/release', 11)
    await point('production/previous', 9)
    expect(prune()).toContain('Kept v0.1.9 v0.1.11.')
    expect(await removedImages()).toEqual([`sha256:${imageId(8)}`, `sha256:${imageId(10)}`])
    expect(await releases()).toEqual([directory(11), directory(12), directory(9)])
    expect((await readdir(join(root, 'incoming'))).sort()).toEqual([
      'contexta-server-v0.1.11-image.tar.gz',
      'contexta-server-v0.1.11.manifest',
      'contexta-server-v0.1.12-image.tar.gz',
      'contexta-server-v0.1.12.manifest',
      'contexta-server-v0.1.9-image.tar.gz',
      'contexta-server-v0.1.9.manifest',
      'notes.txt',
      'staging',
    ])
  })

  it('keeps the production release and its rollback target while staging is ahead', async () => {
    await install([8, 9, 10, 11])
    await point('staging/release', 11)
    await point('staging/previous', 10)
    await point('production/release', 9)
    await point('production/previous', 8)
    prune()
    expect(await removedImages()).toEqual([`sha256:${imageId(10)}`])
  })

  it('removes nothing without a recorded running release', async () => {
    await install([8, 9])
    await point('production/previous', 8)
    expect(prune).toThrow('No running release is recorded')
    expect(await removedImages()).toEqual([])
    expect(await releases()).toHaveLength(2)
  })
})
