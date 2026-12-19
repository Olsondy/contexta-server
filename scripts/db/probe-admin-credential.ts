import dotenv from 'dotenv'

dotenv.config({ quiet: true })

const email = process.env.ADMIN_PROBE_EMAIL?.trim().toLowerCase()
const password = process.env.ADMIN_PROBE_PASSWORD
const bootstrap = process.argv.includes('--bootstrap')
const remove = process.argv.includes('--remove')

if (!email || !password) {
  throw new Error('ADMIN_PROBE_EMAIL and ADMIN_PROBE_PASSWORD are required')
}
if (password.length < 12) throw new Error('ADMIN_PROBE_PASSWORD must be at least 12 characters')
if (bootstrap && remove) throw new Error('--bootstrap and --remove cannot be combined')

const { auth } = await import('@/modules/auth/auth')
const { sql } = await import('@/db/client')

try {
  const context = await auth.$context
  const existing = await context.internalAdapter.findUserByEmail(email, { includeAccounts: true })

  if (remove) {
    if (existing) {
      await sql.begin(async (transaction) => {
        await transaction`delete from admin_sessions where user_id = ${existing.user.id}`
        await transaction`delete from admin_accounts where user_id = ${existing.user.id}`
        await transaction`delete from admin_users where id = ${existing.user.id}`
      })
    }
    console.info(`Administrator credential probe removed for ${email}`)
    process.exitCode = 0
  } else {
    if (bootstrap && !existing) {
      await auth.api.createUser({
        body: {
          email,
          password,
          name: 'Contexta Rebuild Verification',
          role: 'admin',
        },
      })
    } else if (bootstrap && existing) {
      throw new Error(`Probe administrator already exists for ${email}`)
    } else if (!existing) {
      throw new Error(`Probe administrator does not exist for ${email}`)
    }

    const result = await auth.api.signInEmail({
      body: { email, password, rememberMe: false },
      returnHeaders: true,
    })
    const cookie = result.headers
      .getSetCookie()
      .map((value) => value.split(';', 1)[0])
      .join('; ')
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) })
    if (!session || session.user.id !== result.response.user.id || session.user.role !== 'admin') {
      throw new Error('Known administrator credential did not produce a verified admin session')
    }
    console.info(`Administrator credential login verified for ${email}`)
  }
} finally {
  await sql.end()
}
