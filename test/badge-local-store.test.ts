import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import {
  createBadgeLocalStore,
  maximumBadgeBytes,
  prepareBadgeImage,
} from '@/modules/badge-assets/local-store'
import { defaultBadgeDefinitions } from '@/modules/learning-rewards/badge-definition'

async function png(width = 512, height = width) {
  return sharp({
    create: { width, height, channels: 4, background: { r: 204, g: 40, b: 80, alpha: 0.4 } },
  })
    .png()
    .toBuffer()
}
describe('local medal PNG processing and persistence', () => {
  it('decodes actual pixels, resizes to RGBA and preserves alpha in both variants', async () => {
    const pair = await prepareBadgeImage(await png(1024))
    for (const [variant, bytes] of Object.entries(pair)) {
      const metadata = await sharp(bytes).metadata()
      expect(metadata).toMatchObject({
        width: 512,
        height: 512,
        channels: 4,
        format: 'png',
        hasAlpha: true,
      })
      const pixels = await sharp(bytes).raw().toBuffer()
      expect(pixels[3]).toBe(102)
      if (variant === 'grayscale') expect(pixels[0]).toBe(pixels[1])
      else expect(pixels[0]).not.toBe(pixels[1])
    }
    await expect(prepareBadgeImage(await png(4096))).resolves.toHaveProperty('color')
  })
  it('rejects forged, oversized, truncated and non-square or out-of-range images', async () => {
    const source = await png()
    for (const invalid of [
      Buffer.from('not-a-png'),
      Buffer.alloc(maximumBadgeBytes + 1),
      source.subarray(0, 30),
      await png(511),
      await png(512, 1024),
      await png(4097),
    ]) {
      await expect(prepareBadgeImage(invalid)).rejects.toThrow()
    }
  })
  it('publishes whole immutable pairs, retains old versions and survives a new store instance', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'contexta-medal-local-'))
    try {
      const store = createBadgeLocalStore(directory)
      await store.initializeDefaults()
      const initial = defaultBadgeDefinitions[0]
      if (!initial) throw new Error('Missing initial definition')
      const initialPath = path.join(directory, initial.id, initial.assetVersion, 'color.png')
      const before = await stat(initialPath)
      const one = await prepareBadgeImage(await png())
      const two = await prepareBadgeImage(
        await sharp(one.color).negate({ alpha: false }).png().toBuffer(),
      )
      const first = await store.publish('badge_example', one)
      const second = await store.publish('badge_example', two)
      expect(first).not.toBe(second)
      await store.initializeDefaults()
      expect((await stat(initialPath)).mtimeMs).toBe(before.mtimeMs)
      const defaultGray = path.join(directory, initial.id, initial.assetVersion, 'grayscale.png')
      await rm(defaultGray)
      await store.initializeDefaults()
      expect(await readFile(defaultGray)).toEqual(
        await readFile(
          path.join('public/badge-assets', initial.id, initial.assetVersion, 'grayscale.png'),
        ),
      )
      expect((await stat(initialPath)).mtimeMs).toBe(before.mtimeMs)
      const restarted = createBadgeLocalStore(directory)
      expect(await restarted.read('badge_example', first, 'color')).toEqual(one.color)
      expect(await restarted.read('badge_example', second, 'grayscale')).toEqual(two.grayscale)
      expect(await restarted.publish('badge_example', one)).toBe(first)
      const corrupted = path.join(directory, 'badge_example', first, 'color.png')
      await writeFile(corrupted, 'corrupted')
      await expect(restarted.publish('badge_example', one)).rejects.toThrow(/immutable/)
      expect(await readFile(corrupted, 'utf8')).toBe('corrupted')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  it('keeps independent environment roots and rejects traversal and symlink escape', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'contexta-medal-isolation-'))
    try {
      const staging = createBadgeLocalStore(path.join(root, 'staging'))
      const production = createBadgeLocalStore(path.join(root, 'production'))
      const pair = await prepareBadgeImage(await png())
      const version = await staging.publish('badge_example', pair)
      expect(await production.read('badge_example', version, 'color')).toBeNull()
      await expect(staging.read('../outside', version, 'color')).rejects.toThrow()
      await production.initializeDefaults()
      await symlink(
        path.join(root, 'production'),
        path.join(root, 'staging', 'badge_escape'),
        process.platform === 'win32' ? 'junction' : undefined,
      )
      // mkdir creates the external destination; realpath refuses writes beyond the configured root.
      await expect(staging.publish('badge_escape', pair)).rejects.toThrow(/root/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
