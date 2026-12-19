import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const version = 'v1.2.3'
const commit = 'a'.repeat(40)
const imageId = `sha256:${'b'.repeat(64)}`
const script = resolve('scripts/deploy/build-release.sh')
const roots: string[] = []

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'contexta-image-import-'))
  roots.push(root)
  const sourceName = `contexta-server-${version}`
  for (const directory of [
    `source/${sourceName}`,
    'build/dist',
    'state/state',
    'state/releases',
    'bin',
  ]) {
    mkdirSync(join(root, directory), { recursive: true })
  }
  writeFileSync(join(root, `source/${sourceName}/package.json`), '{}')
  writeFileSync(join(root, 'build/dist/probe.js'), '')
  execFileSync('tar', [
    '-czf',
    join(root, `${sourceName}.tar.gz`),
    '-C',
    join(root, 'source'),
    sourceName,
  ])
  execFileSync('tar', [
    '-czf',
    join(root, `${sourceName}-build.tar.gz`),
    '-C',
    join(root, 'build'),
    'dist',
  ])
  writeFileSync(join(root, `${sourceName}-image.tar.gz`), 'fixture image; Podman is stubbed')
  const digest = (name: string) =>
    createHash('sha256')
      .update(readFileSync(join(root, name)))
      .digest('hex')
  const assets = [
    `${sourceName}.tar.gz`,
    `${sourceName}-build.tar.gz`,
    `${sourceName}-image.tar.gz`,
  ] as const
  const checksums = join(root, 'release.sha256')
  const manifest = join(root, 'release.manifest')
  writeFileSync(checksums, assets.map((name) => `${digest(name)}  ${name}\n`).join(''))
  writeFileSync(
    manifest,
    [
      `VERSION=${version}`,
      `COMMIT=${commit}`,
      `ASSET=${assets[0]}`,
      `SHA256=${digest(assets[0])}`,
      `BUILD_ASSET=${assets[1]}`,
      `BUILD_SHA256=${digest(assets[1])}`,
      `BUILD_NODE=v22.20.0`,
      `IMAGE_ASSET=${assets[2]}`,
      `IMAGE_SHA256=${digest(assets[2])}`,
      `IMAGE_ID=${imageId}`,
      'IMAGE_PLATFORM=linux/amd64',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(root, 'images.env'),
    `CONTEXTA_NODE_IMAGE=docker.io/library/node@sha256:${'c'.repeat(64)}\nCONTEXTA_NPM_REGISTRY=https://registry.npmjs.org\n`,
  )
  writeFileSync(
    join(root, 'bin/podman'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$PROBE_ROOT/calls"
case "$1" in
  inspect) printf 'false\\n' ;;
  load|build) ;;
  image)
    case "$4" in
      *revision*) printf '%s\\n' '${commit}' ;;
      *version*) printf '%s\\n' "\${PROBE_VERSION:-${version}}" ;;
      *Architecture*) printf '%s\\n' 'linux/amd64' ;;
      *) printf '%s\\n' '${imageId.slice(7)}' ;;
    esac ;;
  *) exit 90 ;;
esac
`,
    { mode: 0o755 },
  )
  const run = (args: string[] = [], env: Record<string, string> = {}) =>
    execFileSync('bash', [script, join(root, assets[0]), checksums, manifest, ...args], {
      env: {
        ...process.env,
        PATH: `${join(root, 'bin')}:${process.env.PATH}`,
        PROBE_ROOT: root,
        CONTEXTA_STATE_ROOT: join(root, 'state'),
        CONTEXTA_IMAGES_ENV: join(root, 'images.env'),
        ...env,
      },
      encoding: 'utf8',
      stdio: 'pipe',
    })
  return {
    root,
    run,
    manifest,
    image: join(root, assets[2]),
    release: join(root, 'state/releases', `${version}-${commit}`, 'release.env'),
    calls: () => (existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''),
  }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe.skipIf(process.platform !== 'linux')('release image transport', () => {
  it('imports and records the immutable identity without building or changing deployment pointers', () => {
    const f = fixture()
    f.run()
    expect(f.calls()).toContain('load --input')
    expect(f.calls()).not.toContain('build --')
    expect(f.calls()).not.toContain('compose')
    expect(readFileSync(f.release, 'utf8')).toContain(`CONTEXTA_APPLICATION_IMAGE=${imageId}`)
    expect(() => f.run()).toThrow()
  })

  it('rejects a corrupt archive before invoking Podman or registering a release', () => {
    const f = fixture()
    writeFileSync(f.image, 'corrupt')
    expect(() => f.run()).toThrow()
    expect(f.calls()).toBe('')
    expect(existsSync(f.release)).toBe(false)
  })

  it('rejects mismatched image labels without registering a release', () => {
    const f = fixture()
    expect(() => f.run([], { PROBE_VERSION: 'v9.9.9' })).toThrow()
    expect(existsSync(f.release)).toBe(false)
    expect(f.calls()).not.toContain('compose')
  })

  it('rejects unsupported platform metadata before loading', () => {
    const f = fixture()
    writeFileSync(
      f.manifest,
      readFileSync(f.manifest, 'utf8').replace('linux/amd64', 'linux/arm64'),
    )
    expect(() => f.run()).toThrow()
    expect(f.calls()).toBe('')
  })

  it('can explicitly assemble from compiled assets even when image metadata is present', () => {
    const f = fixture()
    f.run(['--assemble'])
    expect(f.calls()).toContain('build --format=docker --pull=never')
    expect(f.calls()).not.toContain('load --input')
    expect(readFileSync(f.release, 'utf8')).toContain(`CONTEXTA_APPLICATION_COMMIT=${commit}`)
  })

  it('keeps existing four-asset releases compatible with server assembly', () => {
    const f = fixture()
    writeFileSync(
      f.manifest,
      readFileSync(f.manifest, 'utf8')
        .split('\n')
        .filter((line) => !line.startsWith('IMAGE_'))
        .join('\n'),
    )
    f.run()
    expect(f.calls()).toContain('build --format=docker --pull=never')
    expect(existsSync(f.release)).toBe(true)
  })
})
