import { NextResponse } from 'next/server'
import { getServerEnvironment } from '@/config/env'
import { createContentSecurityPolicy } from '@/lib/content-security-policy'

export function proxy() {
  const response = NextResponse.next()
  // Read runtime configuration so the same release can serve staging and production.
  response.headers.set(
    'Content-Security-Policy',
    createContentSecurityPolicy(getServerEnvironment(), process.env.NODE_ENV === 'development'),
  )
  return response
}
