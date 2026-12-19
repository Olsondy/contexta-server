import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { betterAuth } from 'better-auth'
import { nextCookies } from 'better-auth/next-js'
import { admin as adminPlugin } from 'better-auth/plugins'
import { getServerEnvironment } from '@/config/env'
import { db } from '@/db/client'
import {
  adminAccounts,
  adminRateLimits,
  adminSessions,
  adminUsers,
  adminVerifications,
} from '@/db/schema'
import {
  adminAccessControl,
  administratorRole,
  betterAuthAdminRoles,
  editorRole,
  publisherRole,
} from '@/modules/auth/roles'

const env = getServerEnvironment()

export const auth = betterAuth({
  appName: 'Edition Loom',
  baseURL: env.BETTER_AUTH_URL,
  basePath: '/api/auth',
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: {
      user: adminUsers,
      session: adminSessions,
      account: adminAccounts,
      verification: adminVerifications,
      rateLimit: adminRateLimits,
    },
    transaction: true,
  }),
  user: {
    modelName: 'user',
  },
  session: {
    modelName: 'session',
    expiresIn: 60 * 60 * 12,
    updateAge: 60 * 30,
    freshAge: 60 * 30,
  },
  account: {
    modelName: 'account',
    accountLinking: {
      enabled: false,
    },
  },
  verification: {
    modelName: 'verification',
    storeIdentifier: 'hashed',
  },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    requireEmailVerification: false,
    minPasswordLength: 12,
    maxPasswordLength: 128,
  },
  rateLimit: {
    enabled: true,
    storage: 'database',
    modelName: 'rateLimit',
    window: 60,
    max: 60,
    customRules: {
      '/sign-in/email': {
        window: 60,
        max: 5,
      },
    },
  },
  advanced: {
    useSecureCookies: env.APP_ENV === 'staging' || env.APP_ENV === 'production',
    cookiePrefix: 'contexta-admin',
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: env.APP_ENV === 'staging' || env.APP_ENV === 'production',
    },
    database: {
      generateId: () => crypto.randomUUID(),
    },
  },
  trustedOrigins: [new URL(env.BETTER_AUTH_URL).origin],
  plugins: [
    adminPlugin({
      ac: adminAccessControl,
      roles: {
        editor: editorRole,
        publisher: publisherRole,
        admin: administratorRole,
      },
      defaultRole: 'editor',
      adminRoles: Object.keys(betterAuthAdminRoles),
      bannedUserMessage: '该管理员账号已停用，请联系系统管理员。',
    }),
    nextCookies(),
  ],
})
