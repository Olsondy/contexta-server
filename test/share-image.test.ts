import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setRenderFontOverridesForTest } from '@/lib/render-fonts'
import {
  FakeObjectStorageProvider,
  ObjectStorageError,
  resetFakeObjectStorage,
} from '@/modules/object-storage'
import {
  createShareImagePublisher,
  renderShareImage,
  shareImageObjectKey,
  shareImageSentence,
} from '@/modules/share-challenges/share-image'
import { testRenderFontOverrides } from './setup-render-fonts'

const input = {
  releaseItemId: '00000000-0000-4000-8000-000000000001',
  questionId: '00000000-0000-4000-8000-000000000002',
  content: { context: 'Fresh water was prized.', targetText: 'prized' },
}

beforeEach(() => resetFakeObjectStorage())
afterEach(() => setRenderFontOverridesForTest(testRenderFontOverrides))

describe('share images (ADR 0103 §2)', () => {
  it('draws a 1000×800 PNG from the sentence that holds the target', async () => {
    const png = await renderShareImage({
      context: 'The valley was dry. For the settlers, fresh water was the most prized resource.',
      targetText: 'prized',
    })
    expect(await sharp(png).metadata()).toMatchObject({
      format: 'png',
      width: 1000,
      height: 800,
    })
    expect(
      shareImageSentence('The valley was dry. Water was prized there. Land was cheap.', 'Prized'),
    ).toBe('Water was prized there.')
  })

  it('answers with null when the first render misses its budget, then reuses the stored image', async () => {
    let renders = 0
    let finish: () => void = () => {}
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })
    const publish = createShareImagePublisher({
      storage: async () => new FakeObjectStorageProvider(),
      budgetMs: 20,
      render: async () => {
        renders += 1
        await new Promise((resolve) => setTimeout(resolve, 60))
        finish()
        return new TextEncoder().encode('png')
      },
    })

    expect(await publish(input)).toBeNull()
    await finished
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(decodeURIComponent((await publish(input)) ?? '')).toContain(
      shareImageObjectKey(input.releaseItemId, input.questionId),
    )
    expect(renders).toBe(1)
  })

  it('answers with null instead of failing the share when storage is down', async () => {
    const publish = createShareImagePublisher({
      storage: async () => {
        throw new ObjectStorageError({ message: 'down', category: 'unavailable' })
      },
    })
    expect(await publish(input)).toBeNull()
  })

  it('shares without an image when the render fonts are not installed (ADR 0119)', async () => {
    setRenderFontOverridesForTest({ 'latin-medium': 'missing/satoshi-latin-500-normal.woff2' })
    const publish = createShareImagePublisher({
      storage: async () => new FakeObjectStorageProvider(),
    })

    expect(await publish(input)).toBeNull()
  })
})
