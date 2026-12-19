import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveBadgeAssets } from '@/modules/badge-assets/registry'
import { generateClientApiFixtureDocument } from '@/modules/client-api/fixtures'
import { badgeMaterial, rewardBadgeIds } from '@/modules/learning-rewards/badge-registry'

describe('registered medal artwork delivery', () => {
  it('returns both actual transparent PNGs for all twelve registered medals', async () => {
    const assets = resolveBadgeAssets('https://assets.example.test')
    expect(assets.map((asset) => asset.badgeId)).toEqual([...rewardBadgeIds])
    expect(assets.filter((asset) => asset.material === 'silver')).toHaveLength(8)
    expect(assets.filter((asset) => asset.material === 'gold')).toHaveLength(4)
    for (const asset of assets) {
      expect(asset.material).toBe(badgeMaterial(asset.badgeId))
      for (const urlValue of [asset.colorUrl, asset.grayscaleUrl]) {
        const url = new URL(urlValue)
        expect(url.origin).toBe('https://assets.example.test')
        const pixels = await readFile(path.join('public', url.pathname))
        expect(pixels.readUInt32BE(16)).toBe(512)
        expect(pixels.readUInt32BE(20)).toBe(512)
        expect([3, 6]).toContain(pixels[25]) // Indexed transparency or RGBA.
        expect(pixels.length).toBeLessThanOrEqual(
          url.pathname.endsWith('/color.png') ? 95_000 : 55_000,
        )
        expect((await readFile(path.join('docs/api/fixtures', url.pathname))).equals(pixels)).toBe(
          true,
        )
      }
    }
    const fixture = generateClientApiFixtureDocument().fixtures.find(
      (entry) => entry.name === 'account-medals-eight-silver-four-gold',
    )
    expect(fixture?.body.badgeAssets).toHaveLength(12)
    expect(fixture?.body.badges).toHaveLength(12)
  })

  it('publishes deterministically, checks without writes, and rejects stale or overwritten files', () => {
    const python = process.platform === 'win32' ? 'python' : 'python3'
    const output = execFileSync(
      python,
      [
        '-c',
        `
import importlib.util, json, shutil, sys, tempfile
from pathlib import Path
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('publisher', 'scripts/badges/publish-assets.py')
publisher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)
with tempfile.TemporaryDirectory(prefix='contexta-badge-publish-') as temporary:
    root = Path(temporary)
    shutil.copytree(publisher.SOURCE, root / 'source')
    publisher.SOURCE = root / 'source'
    publisher.PUBLIC = root / 'public'
    publisher.FIXTURE = root / 'fixture'
    publisher.INDEX = root / 'registry.json'
    publisher.publish()
    before = {p: (p.stat().st_mtime_ns, p.read_bytes()) for p in root.rglob('*') if p.is_file()}
    publisher.publish(True)
    assert all((p.stat().st_mtime_ns, p.read_bytes()) == value for p, value in before.items())
    manifest_path = publisher.SOURCE / 'derived/manifest.json'
    original_manifest = manifest_path.read_bytes()
    manifest = json.loads(original_manifest)
    manifest['assets'].pop()
    manifest_path.write_text(json.dumps(manifest))
    try:
        publisher.publish(True)
    except ValueError:
        pass
    else:
        raise AssertionError('Incomplete default catalog was accepted')
    manifest_path.write_bytes(original_manifest)
    source = publisher.SOURCE / manifest['assets'][0]['source']
    original_source = source.read_bytes()
    source.write_bytes(b'changed source')
    try:
        publisher.publish(True)
    except ValueError:
        pass
    else:
        raise AssertionError('Changed source provenance was accepted')
    source.write_bytes(original_source)
    destination = next(publisher.PUBLIC.rglob('color.png'))
    destination.write_bytes(b'corrupt')
    try:
        publisher.publish()
    except ValueError:
        pass
    else:
        raise AssertionError('Overwriting immutable bytes was accepted')
    shutil.rmtree(publisher.PUBLIC)
    try:
        publisher.publish(True)
    except ValueError:
        pass
    else:
        raise AssertionError('Missing assets were accepted')
`,
      ],
      { encoding: 'utf8' },
    )
    expect(output).toContain('Published 12 badge image pairs')
    expect(output).toContain('Checked 12 badge image pairs')
  }, 30_000)
})
