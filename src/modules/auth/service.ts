import { APIError, isAPIError } from 'better-auth/api'
import { parseSetCookieHeader, toCookieOptions } from 'better-auth/cookies'
import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { auth } from '@/modules/auth/auth'
import {
  type AdminPermissionRequest,
  type AdminRole,
  hasAdminPermission,
  isAdminRole,
} from '@/modules/auth/roles'

const loginInputSchema = z.object({
  email: z
    .string()
    .trim()
    .email('请输入有效邮箱')
    .transform((value) => value.toLowerCase()),
  password: z.string().min(1, '请输入密码').max(128, '密码长度不能超过 128 个字符'),
})

export type AdminSessionContext = {
  user: {
    id: string
    name: string
    email: string
    role: AdminRole
  }
  session: {
    id: string
    expiresAt: Date
  }
}

export type LoginActionState = {
  error?: string
  fieldErrors?: {
    email?: string[]
    password?: string[]
  }
}

function toAdminSessionContext(
  session: Awaited<ReturnType<typeof auth.api.getSession>>,
): AdminSessionContext | null {
  if (!session || !isAdminRole(session.user.role)) return null

  return {
    user: {
      id: session.user.id,
      name: session.user.name,
      email: session.user.email,
      role: session.user.role,
    },
    session: {
      id: session.session.id,
      expiresAt: session.session.expiresAt,
    },
  }
}

async function getSessionFromHeaders(requestHeaders: Headers): Promise<AdminSessionContext | null> {
  try {
    const session = await auth.api.getSession({ headers: requestHeaders })
    return toAdminSessionContext(session)
  } catch {
    return null
  }
}

async function applyResponseCookies(responseHeaders: Headers): Promise<void> {
  const cookieStore = await cookies()
  const setCookieHeader = responseHeaders.get('set-cookie')
  if (!setCookieHeader) return

  const parsedCookies = parseSetCookieHeader(setCookieHeader)
  for (const [name, attributes] of parsedCookies) {
    cookieStore.set(name, attributes.value, toCookieOptions(attributes))
  }
}

function loginErrorMessage(error: unknown): string {
  if (isAPIError(error)) {
    if (error.statusCode === 429) return '登录尝试过于频繁，请稍后再试。'
    if (error.statusCode === 401 || error.statusCode === 400) return '邮箱或密码不正确。'
    if (error.statusCode === 403) return error.message || '该管理员账号无法登录。'
  }

  return '登录暂时不可用，请稍后再试。'
}

function cookieHeaderValue(setCookie: string): string {
  return setCookie.split(';', 1)[0] ?? ''
}

export async function getOptionalAdminSession(): Promise<AdminSessionContext | null> {
  return getSessionFromHeaders(await headers())
}

export async function requireAdminSession(): Promise<AdminSessionContext> {
  const session = await getOptionalAdminSession()
  if (session === null) redirect('/login')
  return session
}

export async function requireAdminPermission(
  permissions: AdminPermissionRequest,
): Promise<AdminSessionContext> {
  const session = await requireAdminSession()
  if (!hasAdminPermission(session.user.role, permissions)) redirect('/dashboard/forbidden')
  return session
}

export async function loginAdmin(
  _previousState: LoginActionState,
  formData: FormData,
): Promise<LoginActionState> {
  const parsed = loginInputSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  })

  if (!parsed.success) {
    return {
      fieldErrors: parsed.error.flatten().fieldErrors,
    }
  }

  try {
    const requestHeaders = await headers()
    const result = await auth.api.signInEmail({
      body: {
        email: parsed.data.email,
        password: parsed.data.password,
        rememberMe: false,
      },
      headers: requestHeaders,
      returnHeaders: true,
    })

    if (!isAdminRole(result.response.user.role)) return { error: '该账号没有管理端角色。' }

    const authenticatedHeaders = new Headers(requestHeaders)
    const setCookies = result.headers.getSetCookie()
    if (setCookies.length > 0) {
      authenticatedHeaders.set('cookie', setCookies.map(cookieHeaderValue).join('; '))
    }

    const session = await getSessionFromHeaders(authenticatedHeaders)
    if (!session || session.user.id !== result.response.user.id) {
      return { error: '管理员会话验证失败，请重试。' }
    }

    await applyResponseCookies(result.headers)
  } catch (error) {
    return { error: loginErrorMessage(error) }
  }

  redirect('/dashboard')
}

export async function logoutAdmin(): Promise<never> {
  try {
    const signOutResult = await auth.api.signOut({
      headers: await headers(),
      returnHeaders: true,
    })
    await applyResponseCookies(signOutResult.headers)
  } catch (error) {
    if (!(error instanceof APIError)) throw error
  }

  redirect('/login')
}
