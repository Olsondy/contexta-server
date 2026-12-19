import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, unlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { pruneAssets } from '../scripts/release/prune-builder-assets.mjs'

const suffixes = ['.tar.gz', '-build.tar.gz', '-image.tar.gz', '.sha256', '.manifest']

async function fixture(root, version, time) {
  const assets = []
  for (const suffix of suffixes) {
    const name = `contexta-server-${version}${suffix}`
    const bytes = Buffer.from(name)
    const file = path.join(root, name)
    await writeFile(file, bytes)
    await utimes(file, time, time)
    assets.push({
      name,
      state: 'uploaded',
      digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    })
  }
  return { tag_name: version, draft: false, assets }
}

async function withDirectory(run) {
  const directory = await mkdtemp(path.join(tmpdir(), 'release-retention-'))
  try {
    await run(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

describe('builder release asset retention', () => {
  it('keeps the current and previous set and removes only a fully verified older set', async () => {
    await withDirectory(async (directory) => {
      const old = await fixture(directory, 'v0.1.1', 1000)
      await fixture(directory, 'v0.1.2', 2000)
      await fixture(directory, 'v0.1.3', 3000)
      await writeFile(path.join(directory, 'unrelated.txt'), 'keep')

      const result = await pruneAssets(directory, 'v0.1.3', async () => old)
      assert.equal(result.retained, 'v0.1.2')
      assert.deepEqual(result.removed, ['v0.1.1'])
      assert.deepEqual(result.preserved, [])
      const names = await readdir(directory)
      assert.equal(names.filter((name) => name.includes('v0.1.1')).length, 0)
      assert.equal(names.filter((name) => name.includes('v0.1.2')).length, 5)
      assert.equal(names.filter((name) => name.includes('v0.1.3')).length, 5)
      assert.equal(await readFile(path.join(directory, 'unrelated.txt'), 'utf8'), 'keep')
    })
  })

  it('preserves all assets if remote verification fails, is incomplete or differs', async () => {
    for (const failure of ['unavailable', 'missing', 'changed', 'draft']) {
      await withDirectory(async (directory) => {
        const old = await fixture(directory, 'v0.1.1', 1000)
        await fixture(directory, 'v0.1.2', 2000)
        await fixture(directory, 'v0.1.3', 3000)
        if (failure === 'missing') old.assets.pop()
        if (failure === 'changed') old.assets[0].digest = `sha256:${'0'.repeat(64)}`
        if (failure === 'draft') old.draft = true
        const result = await pruneAssets(directory, 'v0.1.3', async () => {
          if (failure === 'unavailable') throw new Error('offline')
          return old
        })
        assert.deepEqual(result.removed, [])
        assert.equal(result.preserved[0].version, 'v0.1.1')
        assert.equal((await readdir(directory)).length, 15)
      })
    }
  })

  it('never deletes incomplete historical sets and refuses an incomplete current set', async () => {
    await withDirectory(async (directory) => {
      await fixture(directory, 'v0.1.1', 1000)
      await unlink(path.join(directory, 'contexta-server-v0.1.1-image.tar.gz'))
      await fixture(directory, 'v0.1.2', 2000)
      await fixture(directory, 'v0.1.3', 3000)
      const result = await pruneAssets(directory, 'v0.1.3', async () => {
        throw new Error('incomplete sets must not be queried')
      })
      assert.deepEqual(result.removed, [])
      assert.equal((await readdir(directory)).length, 14)
      await unlink(path.join(directory, 'contexta-server-v0.1.3.sha256'))
      await assert.rejects(pruneAssets(directory, 'v0.1.3'), /incomplete/)
      assert.equal((await readdir(directory)).length, 13)
    })
  })
})
