import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  CapacityGuardedObjectStorageProvider,
  FakeObjectStorageProvider,
} from '@/modules/object-storage'

async function repositoryFile(path: string): Promise<string> {
  return readFile(new URL(`../${path}`, import.meta.url), 'utf8')
}

const execFileAsync = promisify(execFile)
const python = process.platform === 'win32' ? 'python' : 'python3'

describe('private Garage deployment contract', () => {
  it('pins Garage and keeps single-node data durable without publishing RPC', async () => {
    const [compose, images] = await Promise.all([
      repositoryFile('deploy/compose/infra.yml'),
      repositoryFile('deploy/host/images.env.example'),
    ])

    expect(images).toContain(
      'docker.io/dxflrs/garage:v2.4.1@sha256:9c96caa2612d3411acc5b0e6701fb238dbfba33e533a6d7d3d811a4b12d0d020',
    )
    expect(compose).toContain('/srv/contexta/infra/garage/meta:/var/lib/garage/meta')
    expect(compose).toContain('/srv/contexta/infra/garage/data:/var/lib/garage/data')
    expect(compose).toContain('127.0.0.1:3900:3900')
    expect(compose).toContain('127.0.0.1:3903:3903')
    expect(compose).not.toMatch(/\n\s*-\s*(?:127\.0\.0\.1:)?3901:3901/)
  })

  it('keeps path-style S3 and a separate website listener without bucket-domain routing', async () => {
    const configuration = await repositoryFile('deploy/garage/garage.toml.example')

    expect(configuration).toContain('replication_factor = 1')
    expect(configuration).toContain('metadata_dir = "/var/lib/garage/meta"')
    expect(configuration).toContain('data_dir = "/var/lib/garage/data"')
    const s3Api = configuration.split('[s3_api]')[1]?.split('[s3_web]')[0]
    expect(s3Api).not.toMatch(/^root_domain\s*=/m)
    expect(configuration).toContain('[s3_web]')
    expect(configuration).toContain('bind_addr = "[::]:3902"')
  })

  it('exposes S3 only through the HTTPS object origin and omits signed queries from logs', async () => {
    const nginx = await repositoryFile('deploy/nginx/contexta.conf')
    const objectNameIndex = nginx.indexOf('server_name objects.mycontexta.com')
    const objectServer = nginx.slice(nginx.lastIndexOf('server {', objectNameIndex))

    expect(nginx).toContain('"$request_method $uri $server_protocol"')
    expect(nginx).not.toContain('$request_uri $server_protocol')
    expect(objectServer).toContain('listen 443 ssl http2;')
    expect(objectServer).toContain('proxy_pass http://127.0.0.1:3900;')
    expect(objectServer).not.toContain('proxy_pass http://127.0.0.1:3903;')
    expect(nginx).toContain('"https://admin.mycontexta.com" $http_origin;')
    expect(nginx).toContain('"https://admin-staging.mycontexta.com" $http_origin;')
    expect(objectServer).toContain('limit_except GET PUT DELETE OPTIONS { deny all; }')
    expect(objectServer).toContain('Access-Control-Allow-Origin $contexta_admin_cors_origin')
    expect(objectServer).toContain(
      'Access-Control-Allow-Headers "Content-Type, If-None-Match, x-amz-meta-sha256"',
    )
  })

  it('creates isolated private media and transfer roles without public grants', async () => {
    const bootstrap = await repositoryFile('scripts/deploy/bootstrap-garage.sh')

    expect(bootstrap).toContain('for environment in local staging production; do')
    expect(bootstrap).toContain('for purpose in media transfer; do')
    expect(bootstrap).toContain('bucket allow --read --write')
    expect(bootstrap).not.toMatch(/--public|bucket website|allow --read --write --owner/)
  })

  it('publishes a fail-closed 70/80 capacity gate and limits object connections', async () => {
    const [probe, service, timer, nginx, production, staging] = await Promise.all([
      repositoryFile('scripts/deploy/storage-capacity-probe.py'),
      repositoryFile('deploy/systemd/contexta-storage-capacity.service'),
      repositoryFile('deploy/systemd/contexta-storage-capacity.timer'),
      repositoryFile('deploy/nginx/contexta.conf'),
      repositoryFile('deploy/compose/production.yml'),
      repositoryFile('deploy/compose/staging.yml'),
    ])

    expect(probe).toContain('disk_percent >= 70')
    expect(probe).toContain('disk_percent >= 80')
    expect(probe).toContain('media_bytes >= 15 * gib')
    expect(probe).toContain('monthly_egress >= 300 * gib')
    expect(probe).toContain('monthly_egress >= 400 * gib')
    expect(service).toContain('ReadWritePaths=/srv/contexta/state/storage')
    expect(timer).toContain('OnUnitActiveSec=5min')
    expect(nginx).toContain('limit_conn contexta_object_connections 20;')
    expect(nginx).toContain('limit_conn_status 429;')
    expect(production).toContain('/srv/contexta/state/storage:/run/contexta/storage-state:ro')
    expect(staging).toContain('/srv/contexta/state/storage:/run/contexta/storage-state:ro')
  })

  it('fault-injects capacity thresholds without touching the host filesystem', async () => {
    const root = await mkdtemp(join(tmpdir(), 'contexta-capacity-probe-'))
    try {
      await execFileAsync(python, [
        'scripts/deploy/storage-capacity-probe.py',
        '--state-root',
        root,
        '--filesystem',
        root,
        '--disk-used-percent',
        '81',
        '--media-bytes',
        String(21 * 1024 ** 3),
        '--monthly-egress-bytes',
        String(401 * 1024 ** 3),
        '--now',
        '2026-09-16T01:00:00Z',
      ])
      const state = JSON.parse(await readFile(join(root, 'status.json'), 'utf8'))
      expect(state).toMatchObject({
        schemaVersion: 'object-storage-capacity.v1',
        writesAllowed: false,
        alerts: [
          'disk_warning',
          'disk_write_block',
          'media_migration_evaluation',
          'media_migration_required',
          'egress_warning',
          'egress_migration_preparation',
        ],
      })
      await expect(readFile(join(root, 'WRITE_BLOCKED'), 'utf8')).resolves.toContain('80%')
      await execFileAsync(python, [
        'scripts/deploy/storage-capacity-probe.py',
        '--state-root',
        root,
        '--filesystem',
        root,
        '--disk-used-percent',
        '69',
        '--media-bytes',
        '0',
        '--monthly-egress-bytes',
        '0',
        '--now',
        '2026-09-16T01:05:00Z',
      ])
      const guarded = new CapacityGuardedObjectStorageProvider(
        new FakeObjectStorageProvider(),
        join(root, 'status.json'),
        () => new Date('2026-09-16T01:06:00Z'),
      )
      await expect(guarded.assertWritable()).resolves.toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses exact retained-object cleanup and encrypted off-site recovery artifacts', async () => {
    const [maintenance, backup, verification, restore, backupTimer] = await Promise.all([
      repositoryFile('scripts/storage/maintenance.ts'),
      repositoryFile('scripts/deploy/backup-offsite.sh'),
      repositoryFile('scripts/deploy/verify-offsite-backup.sh'),
      repositoryFile('scripts/deploy/restore-recovery-drill.sh'),
      repositoryFile('deploy/systemd/contexta-offsite-backup.timer'),
    ])

    expect(maintenance).toContain("action: 'tts_transfer_object.purged'")
    expect(maintenance).toContain("action: 'audio_asset.object_deleted'")
    expect(maintenance).toContain('deleteIfMatch(input)')
    expect(maintenance).not.toMatch(/delete.*prefix/iu)
    expect(backup).toContain('pg_dump --format=custom')
    expect(backup).toContain('| age -r "$CONTEXTA_BACKUP_AGE_RECIPIENT"')
    expect(backup).toContain('rclone copy "$source_remote"')
    expect(backup).toContain('contexta-config.tar.age')
    expect(backup).toContain('rclone.conf')
    expect(verification).toContain('Media hash mismatch')
    expect(restore).toContain('--confirm=RESTORE_TO_EMPTY_RECOVERY_TARGET')
    expect(restore).toContain('pg_restore --exit-on-error')
    expect(restore).toContain('age --decrypt --identity')
    expect(restore).toContain('storage/maintenance.js verify-live')
    expect(backupTimer).toContain('OnCalendar=*-*-* 04:30:00')
  })

  it('lets only Contexta products load fonts cross-origin from the public assets site (ADR 0119)', async () => {
    const nginx = await repositoryFile('deploy/nginx/contexta-assets.conf')
    const fonts = nginx.slice(
      nginx.indexOf('location ^~ /fonts/'),
      nginx.indexOf('location / { return 404; }'),
    )
    const origins = [
      ...(
        nginx.match(/map \$http_origin \$contexta_font_cors_origin \{([^}]*)\}/)?.[1] ?? ''
      ).matchAll(/"([^"]+)" \$http_origin;/g),
    ].map(([, origin]) => origin)

    expect(origins.sort()).toEqual([
      'http://127.0.0.1:3100',
      'http://127.0.0.1:5173',
      'https://admin-staging.mycontexta.com',
      'https://admin.mycontexta.com',
      'https://mycontexta.com',
      'https://servicewechat.com',
      'https://www.mycontexta.com',
    ])
    expect(fonts).toContain(
      'add_header Access-Control-Allow-Origin $contexta_font_cors_origin always;',
    )
    expect(fonts).toContain('add_header Vary Origin always;')
    expect(fonts).not.toContain('Access-Control-Allow-Origin "*"')
  })
})
