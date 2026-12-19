import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import {
  badgeIdSchema,
  badgeVersionSchema,
  defaultBadgeDefinitions,
} from '@/modules/learning-rewards/badge-definition'

export const maximumBadgeBytes = 5 * 1024 * 1024
export class BadgeImageError extends Error {}
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
export type BadgeImagePair = { color: Buffer; grayscale: Buffer }

/** Decode real pixels on the server, reject animation, preserve transparent edges. */
export async function prepareBadgeImage(bytes: Uint8Array): Promise<BadgeImagePair> {
  const buffer = Buffer.from(bytes)
  if (buffer.length > maximumBadgeBytes || !buffer.subarray(0, 8).equals(pngSignature)) {
    throw new BadgeImageError('请选择不超过 5 MB 的 PNG 图片')
  }
  try {
    const image = sharp(buffer, { limitInputPixels: 4096 * 4096, failOn: 'warning' })
    const metadata = await image.metadata()
    if (
      metadata.format !== 'png' ||
      !metadata.width ||
      metadata.width !== metadata.height ||
      metadata.width < 512 ||
      metadata.width > 4096 ||
      (metadata.pages ?? 1) !== 1
    ) {
      throw new BadgeImageError('图片须为边长 512–4096 px 的正方形 PNG')
    }
    const color = await image.resize(512, 512).toColourspace('srgb').ensureAlpha().png().toBuffer()
    // Keep RGB channels even for gray pixels, so both files have the same RGBA contract.
    const grayscale = await sharp(color)
      .greyscale()
      .toColourspace('srgb')
      .ensureAlpha()
      .png()
      .toBuffer()
    return { color, grayscale }
  } catch (error) {
    if (error instanceof BadgeImageError) throw error
    throw new BadgeImageError('无法读取这张 PNG，请重新选择图片')
  }
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}
export function createBadgeLocalStore(
  root: string,
  defaultsRoot = path.resolve('public/badge-assets'),
) {
  const directory = path.resolve(root)
  function versionDirectory(badgeId: string, version: string) {
    return path.join(directory, badgeIdSchema.parse(badgeId), badgeVersionSchema.parse(version))
  }
  async function safeDirectory(target: string) {
    await mkdir(target, { recursive: true })
    const [actualRoot, actualTarget] = await Promise.all([realpath(directory), realpath(target)])
    if (actualTarget !== actualRoot && !actualTarget.startsWith(`${actualRoot}${path.sep}`)) {
      throw new Error('Badge asset path leaves the configured root')
    }
  }
  async function readPair(target: string): Promise<BadgeImagePair> {
    const [color, grayscale] = await Promise.all([
      readFile(path.join(target, 'color.png')),
      readFile(path.join(target, 'grayscale.png')),
    ])
    return { color, grayscale }
  }
  async function writeVersion(badgeId: string, version: string, pair: BadgeImagePair) {
    const target = versionDirectory(badgeId, version)
    await safeDirectory(path.dirname(target))
    // A whole version becomes visible in one rename, never one file at a time.
    const temporary = path.join(directory, badgeId, `.pending-${randomUUID()}`)
    await mkdir(temporary)
    try {
      await Promise.all([
        writeFile(path.join(temporary, 'color.png'), pair.color, { flag: 'wx' }),
        writeFile(path.join(temporary, 'grayscale.png'), pair.grayscale, { flag: 'wx' }),
      ])
      try {
        await rename(temporary, target)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        // Windows reports an existing directory as EPERM instead of EEXIST.
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM') {
          throw error
        }
        const [actualRoot, actualTarget] = await Promise.all([
          realpath(directory),
          realpath(target),
        ])
        if (!actualTarget.startsWith(`${actualRoot}${path.sep}`))
          throw new Error('Invalid badge version directory')
        const current = await readPair(target)
        if (!current.color.equals(pair.color) || !current.grayscale.equals(pair.grayscale)) {
          throw new Error('Cannot overwrite an immutable badge asset version')
        }
      }
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
  return {
    directory,
    async initializeDefaults() {
      for (const definition of defaultBadgeDefinitions) {
        const source = path.join(defaultsRoot, definition.id, definition.assetVersion)
        const expected = await readPair(source)
        const target = versionDirectory(definition.id, definition.assetVersion)
        try {
          await writeVersion(definition.id, definition.assetVersion, expected)
        } catch (error) {
          if (!missing(error)) throw error
          // A previously seeded default may be partly missing. Only fill missing files;
          // existing immutable bytes must still match, and uploaded versions are untouched.
          await safeDirectory(target)
          for (const variant of ['color', 'grayscale'] as const) {
            const file = path.join(target, `${variant}.png`)
            try {
              await writeFile(file, expected[variant], { flag: 'wx' })
            } catch (writeError) {
              if ((writeError as NodeJS.ErrnoException).code !== 'EEXIST') throw writeError
              const [actualRoot, actualFile] = await Promise.all([
                realpath(directory),
                realpath(file),
              ])
              if (!actualFile.startsWith(`${actualRoot}${path.sep}`))
                throw new Error('Invalid default badge asset path')
              if (!(await readFile(actualFile)).equals(expected[variant]))
                throw new Error('Cannot overwrite an immutable badge asset version')
            }
          }
        }
      }
    },
    async publish(badgeId: string, pair: BadgeImagePair) {
      badgeIdSchema.parse(badgeId)
      const version = createHash('sha256')
        .update(badgeId)
        .update('\0rgba512-v1\0')
        .update(pair.color)
        .update(pair.grayscale)
        .digest('hex')
        .slice(0, 16)
      await writeVersion(badgeId, version, pair)
      return version
    },
    async read(badgeId: string, version: string, variant: 'color' | 'grayscale') {
      const target = versionDirectory(badgeId, version)
      try {
        const [actualRoot, actualTarget] = await Promise.all([
          realpath(directory),
          realpath(path.join(target, `${variant}.png`)),
        ])
        if (!actualTarget.startsWith(`${actualRoot}${path.sep}`)) return null
        return await readFile(actualTarget)
      } catch (error) {
        if (missing(error)) return null
        throw error
      }
    },
  }
}
