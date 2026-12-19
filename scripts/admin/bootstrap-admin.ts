import { existsSync } from 'node:fs'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import dotenv from 'dotenv'
import 'dotenv/config'
import { sql } from '@/db/client'
import { appendAuditLog } from '@/modules/audit/service'
import { auth } from '@/modules/auth/auth'

const LOCAL_ADMIN_ENV_FILE = '.local/admin-bootstrap.env'

// An empty ADMIN_BOOTSTRAP_ENV_FILE skips the file, so scripted callers never scrub it.
// Without an explicit path, the Git-ignored local file is read only when it exists.
const adminEnvPath =
  process.env.ADMIN_BOOTSTRAP_ENV_FILE ??
  (existsSync(LOCAL_ADMIN_ENV_FILE) ? LOCAL_ADMIN_ENV_FILE : '')

// Credentials already in the environment win and skip the file; otherwise it only fills gaps.
const hasInlineCredentials = Boolean(
  process.env.ADMIN_BOOTSTRAP_EMAIL && process.env.ADMIN_BOOTSTRAP_PASSWORD,
)
const didLoadAdminEnv = Boolean(
  !hasInlineCredentials &&
    adminEnvPath &&
    dotenv.config({ path: adminEnvPath, quiet: true }).parsed,
)

const email = process.env.ADMIN_BOOTSTRAP_EMAIL?.trim().toLowerCase()
const password = process.env.ADMIN_BOOTSTRAP_PASSWORD
const name = process.env.ADMIN_BOOTSTRAP_NAME?.trim() || 'Contexta Administrator'
const shouldResetExisting = process.env.ADMIN_BOOTSTRAP_RESET_EXISTING === '1'

if (!email || !password) {
  throw new Error(
    'ADMIN_BOOTSTRAP_EMAIL and ADMIN_BOOTSTRAP_PASSWORD are required. ' +
      'Set them in the environment, or copy deploy/host/admin-bootstrap.env.example to ' +
      `${adminEnvPath || LOCAL_ADMIN_ENV_FILE}, fill in real values, then run pnpm admin:bootstrap.`,
  )
}

if (email === 'admin@example.com') {
  throw new Error('ADMIN_BOOTSTRAP_EMAIL is still the example placeholder; use a real address')
}

if (/^change-?me/i.test(password)) {
  throw new Error('ADMIN_BOOTSTRAP_PASSWORD is still the example placeholder; use a real secret')
}

if (password.length < 12) {
  throw new Error('ADMIN_BOOTSTRAP_PASSWORD must be at least 12 characters')
}

async function scrubAdminEnvPassword(envPath: string): Promise<void> {
  try {
    const content = await readFile(envPath, 'utf8')
    const scrubbed = content.replace(/^ADMIN_BOOTSTRAP_PASSWORD=.*$/m, 'ADMIN_BOOTSTRAP_PASSWORD=')
    await writeFile(envPath, scrubbed, { mode: 0o600 })
    await chmod(envPath, 0o600)
    console.info(`Password removed from ${envPath}; keep this file out of version control`)
  } catch (error) {
    console.warn(
      `Could not scrub ${envPath}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

try {
  const context = await auth.$context
  const existing = await context.internalAdapter.findUserByEmail(email, {
    includeAccounts: true,
  })

  let adminUserId: string
  let auditAction: string

  if (existing) {
    if (!shouldResetExisting) {
      throw new Error(`An administrator already exists for ${email}`)
    }

    const passwordHash = await context.password.hash(password)
    const credentialAccount = existing.accounts.find(
      (account) => account.providerId === 'credential',
    )

    if (credentialAccount) {
      await context.internalAdapter.updateAccount(credentialAccount.id, {
        password: passwordHash,
        updatedAt: new Date(),
      })
    } else {
      await context.internalAdapter.linkAccount({
        accountId: existing.user.id,
        providerId: 'credential',
        password: passwordHash,
        userId: existing.user.id,
      })
    }

    await context.internalAdapter.updateUser(existing.user.id, {
      name,
      role: 'admin',
      banned: false,
      banReason: null,
      banExpires: null,
      updatedAt: new Date(),
    })
    await context.internalAdapter.deleteUserSessions(existing.user.id)

    adminUserId = existing.user.id
    auditAction = 'admin.bootstrap_reset'
  } else {
    const result = await auth.api.createUser({
      body: {
        email,
        password,
        name,
        role: 'admin',
      },
    })

    adminUserId = result.user.id
    auditAction = 'admin.bootstrap_created'
  }

  await appendAuditLog(
    {
      adminUserId,
    },
    {
      action: auditAction,
      targetType: 'admin_user',
      targetId: adminUserId,
      metadata: { role: 'admin' },
    },
  )

  console.info(`Administrator bootstrap completed for ${email}`)

  if (didLoadAdminEnv) {
    await scrubAdminEnvPassword(adminEnvPath)
  } else {
    console.warn('ADMIN_BOOTSTRAP_PASSWORD was provided inline; do not commit or share it')
  }
} finally {
  await sql.end()
}
