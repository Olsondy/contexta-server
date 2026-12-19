import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const kept = 'a'.repeat(64)
const stale = 'b'.repeat(64)

// flock is Linux-only, as in the deployment lock tests.
it.skipIf(process.platform !== 'linux')(
  'keeps images referenced by deployment history although Podman prints bare IDs',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'prune-images-test-'))
    try {
      const bin = join(root, 'bin')
      await mkdir(bin)
      await mkdir(join(root, 'state'))
      const removed = join(root, 'removed')
      await writeFile(
        join(bin, 'podman'),
        `#!/usr/bin/env bash
set -euo pipefail
case "$1 \${2:-}" in
  "images "*) printf 'aaaaaaaaaaaa\\nbbbbbbbbbbbb\\n' ;;
  "image inspect") case "\${@: -1}" in aaaaaaaaaaaa) echo ${kept} ;; *) echo ${stale} ;; esac ;;
  "image rm") echo "$3" >> "$REMOVED" ;;
  *) exit 64 ;;
esac
`,
      )
      await chmod(join(bin, 'podman'), 0o755)
      await writeFile(
        join(root, 'state/deployment-history.log'),
        `2026-11-29T00:00:00Z env=staging version=v1 image=sha256:${kept}\n`,
      )
      execFileSync(
        'bash',
        [resolve('scripts/deploy/prune-application-images.sh'), '--confirm-prune'],
        {
          env: {
            ...process.env,
            PATH: `${bin}${delimiter}${process.env.PATH}`,
            CONTEXTA_STATE_ROOT: root,
            REMOVED: removed,
          },
        },
      )
      expect((await readFile(removed, 'utf8')).trim().split('\n')).toEqual([`sha256:${stale}`])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)
