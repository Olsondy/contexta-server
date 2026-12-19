import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { handleGetBuddyAssetBundle } from '@/modules/client-api/buddy-asset-handlers'

const runtime = {
  publicAssetOrigin: 'https://api.example.com',
}

describe('public buddy asset bundles', () => {
  it('returns usable layer URLs for every published base form', async () => {
    for (const buddyId of [
      'timi',
      'robot',
      'strawberry',
      'american-shorthair-cat',
      'dalmatian',
      'calf',
      'happy-fox',
      'panda',
      'ragdoll-cat',
    ]) {
      const response = handleGetBuddyAssetBundle({ buddyId, formId: 'base' }, runtime)
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('public, max-age=300')
      const body = await response.json()
      expect(body.bundle.buddyId).toBe(buddyId)
      expect(body.bundle.entrance.poses).toHaveProperty('rest')
      expect(body.bundle.entrance.poses.settle).not.toEqual(body.bundle.entrance.poses.rest)
      for (const layer of body.bundle.layers) {
        const url = new URL(layer.url)
        expect(url.origin).toBe(runtime.publicAssetOrigin)
        expect(url.pathname).toContain(`/buddy-assets/${buddyId}/base/${body.bundle.version}/`)
        expect((await readFile(path.join('public', url.pathname))).byteLength).toBe(layer.bytes)
      }
    }
  })

  it('returns a stable 404 for an unregistered form', async () => {
    const response = handleGetBuddyAssetBundle({ buddyId: 'timi', formId: 'advanced' }, runtime)
    expect(response.status).toBe(404)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect((await response.json()).code).toBe('BUDDY_ASSET_BUNDLE_NOT_FOUND')
  })
})
