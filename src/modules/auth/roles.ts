import { createAccessControl } from 'better-auth/plugins/access'
import { defaultStatements } from 'better-auth/plugins/admin/access'

export const adminRoles = ['editor', 'publisher', 'admin'] as const
export type AdminRole = (typeof adminRoles)[number]

export const adminPermissionStatements = {
  ...defaultStatements,
  content: ['read', 'create', 'update', 'submit_review', 'approve', 'publish'],
  contentTransfer: ['manage'],
  generationConfig: ['read', 'write'],
  agentCopy: ['read', 'write'],
  audit: ['read'],
  learner: ['read', 'manage'],
  rewardRule: ['read', 'write'],
  buddyCatalog: ['read', 'write'],
  badgeCatalog: ['read', 'write'],
} as const

export const adminAccessControl = createAccessControl(adminPermissionStatements)

export const editorRole = adminAccessControl.newRole({
  user: [],
  session: [],
  content: ['read', 'create', 'update', 'submit_review'],
  contentTransfer: [],
  generationConfig: [],
  agentCopy: ['read', 'write'],
  audit: [],
  learner: [],
  rewardRule: [],
  buddyCatalog: [],
  badgeCatalog: [],
})

export const publisherRole = adminAccessControl.newRole({
  user: [],
  session: [],
  content: ['read', 'create', 'update', 'submit_review', 'approve', 'publish'],
  contentTransfer: [],
  generationConfig: ['read'],
  agentCopy: ['read', 'write'],
  audit: ['read'],
  learner: [],
  rewardRule: [],
  buddyCatalog: [],
  badgeCatalog: [],
})

export const administratorRole = adminAccessControl.newRole({
  user: [...defaultStatements.user],
  session: [...defaultStatements.session],
  content: ['read', 'create', 'update', 'submit_review', 'approve', 'publish'],
  contentTransfer: ['manage'],
  generationConfig: ['read', 'write'],
  agentCopy: ['read', 'write'],
  audit: ['read'],
  learner: ['read', 'manage'],
  rewardRule: ['read', 'write'],
  buddyCatalog: ['read', 'write'],
  badgeCatalog: ['read', 'write'],
})

export const betterAuthAdminRoles = {
  editor: editorRole,
  publisher: publisherRole,
  admin: administratorRole,
}

export type AdminPermissionRequest = {
  content?: (typeof adminPermissionStatements.content)[number][]
  contentTransfer?: (typeof adminPermissionStatements.contentTransfer)[number][]
  generationConfig?: (typeof adminPermissionStatements.generationConfig)[number][]
  agentCopy?: (typeof adminPermissionStatements.agentCopy)[number][]
  audit?: (typeof adminPermissionStatements.audit)[number][]
  learner?: (typeof adminPermissionStatements.learner)[number][]
  rewardRule?: (typeof adminPermissionStatements.rewardRule)[number][]
  buddyCatalog?: (typeof adminPermissionStatements.buddyCatalog)[number][]
  badgeCatalog?: (typeof adminPermissionStatements.badgeCatalog)[number][]
  user?: (typeof defaultStatements.user)[number][]
  session?: (typeof defaultStatements.session)[number][]
}

export function isAdminRole(value: unknown): value is AdminRole {
  return typeof value === 'string' && adminRoles.includes(value as AdminRole)
}

export function hasAdminPermission(role: AdminRole, permissions: AdminPermissionRequest): boolean {
  return betterAuthAdminRoles[role].authorize(permissions).success
}
