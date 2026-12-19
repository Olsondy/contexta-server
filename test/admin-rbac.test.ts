import { describe, expect, it } from 'vitest'
import { hasAdminPermission } from '@/modules/auth/roles'

describe('administrator RBAC', () => {
  it('allows editors to edit and submit content but not approve it', () => {
    expect(hasAdminPermission('editor', { content: ['update', 'submit_review'] })).toBe(true)
    expect(hasAdminPermission('editor', { content: ['approve'] })).toBe(false)
  })

  it('allows publishers to approve and publish content without managing administrators', () => {
    expect(hasAdminPermission('publisher', { content: ['approve', 'publish'] })).toBe(true)
    expect(hasAdminPermission('publisher', { user: ['set-role'] })).toBe(false)
    expect(hasAdminPermission('publisher', { generationConfig: ['read'] })).toBe(true)
    expect(hasAdminPermission('publisher', { generationConfig: ['write'] })).toBe(false)
  })

  it('allows administrators to manage users and read audit records', () => {
    expect(hasAdminPermission('admin', { user: ['create', 'set-role'] })).toBe(true)
    expect(hasAdminPermission('admin', { audit: ['read'] })).toBe(true)
    expect(hasAdminPermission('admin', { generationConfig: ['read', 'write'] })).toBe(true)
    expect(hasAdminPermission('admin', { learner: ['read', 'manage'] })).toBe(true)
  })

  it('keeps global generation configuration outside the editor role', () => {
    expect(hasAdminPermission('editor', { generationConfig: ['read'] })).toBe(false)
    expect(hasAdminPermission('editor', { generationConfig: ['write'] })).toBe(false)
  })

  it('keeps learner account support restricted to administrators', () => {
    expect(hasAdminPermission('editor', { learner: ['read'] })).toBe(false)
    expect(hasAdminPermission('publisher', { learner: ['read'] })).toBe(false)
    expect(hasAdminPermission('publisher', { learner: ['manage'] })).toBe(false)
  })
})
