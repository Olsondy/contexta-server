import { afterEach, expect, it, vi } from 'vitest'
import { GET as pushGet } from '@/app/api/content-transfer/[...operation]/route'
import { GET } from '@/app/dashboard/(protected)/wordbooks/export/[packageId]/download/route'
import ImportRecord from '@/app/dashboard/(protected)/wordbooks/import/[packageId]/page'
import NewImport from '@/app/dashboard/(protected)/wordbooks/import/new/page'
import ImportHistory from '@/app/dashboard/(protected)/wordbooks/import/page'
import { type AdminRole, adminRoles, hasAdminPermission } from '@/modules/auth/roles'
import { contentTransferAccess } from '@/modules/content-transfer/access'
import { requireContentExportActor } from '@/modules/content-transfer/admin-entry'
import * as importService from '@/modules/content-transfer/import-service'
import { readPushSettings, readReceiverKeys } from '@/modules/content-transfer/push-settings'
import * as service from '@/modules/content-transfer/service'

type Environment = 'local' | 'test' | 'staging' | 'production'
const state = vi.hoisted(() => ({
  environment: 'local' as Environment,
  role: 'admin' as AdminRole | null,
}))
vi.mock('@/config/env', async (original) => {
  const actual = await original<typeof import('@/config/env')>()
  return {
    ...actual,
    getServerEnvironment: () => ({ ...actual.getServerEnvironment(), APP_ENV: state.environment }),
  }
})
vi.mock('@/modules/auth/service', () => ({
  getOptionalAdminSession: async () =>
    state.role ? { user: { role: state.role, id: 'admin-1' } } : null,
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('ROUTE_NOT_FOUND')
  },
}))
vi.mock('@/db/client', () => ({ db: {}, sql: {} }))

afterEach(() => {
  state.role = 'admin'
})

const environments = ['local', 'test', 'staging', 'production'] as const
const cases = environments.flatMap((environment) =>
  adminRoles.map((role) => ({ environment, role })),
)
it.each(cases)(
  'resolves export and import rights for $role in $environment',
  async ({ environment, role }) => {
    state.environment = environment
    state.role = role
    const canExport = role === 'admin' && (environment === 'local' || environment === 'test')
    expect(hasAdminPermission(role, { contentTransfer: ['manage'] })).toBe(role === 'admin')
    expect(contentTransferAccess(environment, role)).toEqual({
      canExport,
      canImport: role === 'admin' && environment !== 'local',
    })

    if (role !== 'admin' || environment === 'local') {
      expect(() => readReceiverKeys({ adminUserId: 'admin-1', role })).toThrow(
        importService.ImportAccessDenied,
      )
    }
    if (canExport) {
      await expect(requireContentExportActor()).resolves.toEqual({ adminUserId: 'admin-1', role })
    } else {
      await expect(readPushSettings({ adminUserId: 'admin-1', role })).rejects.toBeInstanceOf(
        service.ExportAccessDenied,
      )
      await expect(requireContentExportActor()).rejects.toThrow('ROUTE_NOT_FOUND')
      const actor = { adminUserId: 'admin-1', role }
      await expect(service.startContentExport({}, actor)).rejects.toBeInstanceOf(
        service.ExportAccessDenied,
      )
      await expect(service.getExportEstimate({}, actor)).rejects.toBeInstanceOf(
        service.ExportAccessDenied,
      )
      await expect(service.readContentExports({ page: 1 }, actor)).rejects.toBeInstanceOf(
        service.ExportAccessDenied,
      )
      const response = await GET(new Request('http://127.0.0.1/download'), {
        params: Promise.resolve({ packageId: 'irrelevant' }),
      })
      expect(response.status).toBe(404)
    }
  },
)

it('returns not found for a direct download without an admin session', async () => {
  state.role = null
  expect(
    (
      await GET(new Request('http://127.0.0.1/download'), {
        params: Promise.resolve({ packageId: 'irrelevant' }),
      })
    ).status,
  ).toBe(404)
})

it('hides online import in local mode, rejects every import page and refuses service calls', async () => {
  state.environment = 'local'
  const actor = { adminUserId: 'admin-1', role: 'admin' } as const
  const id = 'd1acf8fb-5307-4e22-9d0e-d504d7a9aec5'
  await expect(importService.getContentImportEntry(actor)).resolves.toBeUndefined()
  const ping = await pushGet(new Request('http://127.0.0.1/api/content-transfer/ping'), {
    params: Promise.resolve({ operation: ['ping'] }),
  })
  expect(ping.status).toBe(404)
  await expect(ImportHistory({ searchParams: Promise.resolve({}) })).rejects.toThrow(
    'ROUTE_NOT_FOUND',
  )
  await expect(NewImport()).rejects.toThrow('ROUTE_NOT_FOUND')
  await expect(
    ImportRecord({ params: Promise.resolve({ packageId: id }), searchParams: Promise.resolve({}) }),
  ).rejects.toThrow('ROUTE_NOT_FOUND')
  await expect(importService.startContentUpload({}, actor)).rejects.toBeInstanceOf(
    importService.ImportAccessDenied,
  )
  await expect(importService.finishContentUpload(id, actor)).rejects.toBeInstanceOf(
    importService.ImportAccessDenied,
  )
  await expect(importService.readContentImport(id, actor)).rejects.toBeInstanceOf(
    importService.ImportAccessDenied,
  )
  await expect(importService.readImportPreview(id, undefined, actor)).rejects.toBeInstanceOf(
    importService.ImportAccessDenied,
  )
  await expect(importService.openImportPreviewAudio(id, id, false, actor)).rejects.toBeInstanceOf(
    importService.ImportAccessDenied,
  )
})
