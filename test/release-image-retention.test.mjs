import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { selectImages } from '../scripts/release/prune-builder-images.mjs'

const source = 'https://github.com/Olsondy/contexta-server'
const image = (digit, version, created, extra = {}) => ({
  Id: digit.repeat(64),
  Names: [`localhost/contexta-server:${version}`],
  Labels: { 'org.opencontainers.image.source': source },
  Created: created,
  Containers: 0,
  ...extra,
})

describe('builder release image retention', () => {
  it('keeps the requested build and the newest other release, even for an older build', () => {
    const plan = selectImages(
      [image('a', 'v0.1.1', 1), image('b', 'v0.1.2', 2), image('c', 'v0.1.3', 3)],
      `sha256:${'a'.repeat(64)}`,
    )
    assert.equal(plan.current, 'a'.repeat(64))
    assert.equal(plan.retained, 'c'.repeat(64))
    assert.deepEqual(
      plan.remove.map((item) => item.Id),
      ['b'.repeat(64)],
    )
  })

  it('preserves in-use images, unrelated names and source images', () => {
    const plan = selectImages(
      [
        image('a', 'v0.1.4', 4),
        image('b', 'v0.1.3', 3),
        image('c', 'v0.1.2', 2, { Containers: 1 }),
        image('d', 'v0.1.1', 1, {
          Names: ['localhost/contexta-server:v0.1.1', 'other/app:latest'],
        }),
        image('e', 'v0.1.0', 0, { Labels: {} }),
      ],
      'a'.repeat(64),
    )
    assert.deepEqual(
      plan.inUse.map((item) => item.Id),
      ['c'.repeat(64)],
    )
    assert.deepEqual(plan.remove, [])
    assert.equal(plan.retained, 'b'.repeat(64))
  })

  it('refuses cleanup when the requested current image cannot be verified', () => {
    assert.throws(() => selectImages([image('a', 'v0.1.1', 1)], 'b'.repeat(64)))
    assert.throws(() => selectImages([], 'invalid'))
  })

  it('preserves an image with an unrelated alias reported in a separate entry', () => {
    const plan = selectImages(
      [
        image('a', 'v0.1.3', 3),
        image('b', 'v0.1.2', 2),
        image('c', 'v0.1.1', 1),
        image('c', 'v0.1.1', 1, { Names: ['other/app:latest'] }),
      ],
      'a'.repeat(64),
    )
    assert.deepEqual(plan.remove, [])
  })
})
