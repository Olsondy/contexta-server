import { NextResponse } from 'next/server'
import { createRequestId } from '@/lib/request-id'

export interface ApiErrorBody {
  code: string
  message: string
  requestId: string
  details?: unknown
}

export function apiOk<T extends Record<string, unknown>>(
  data: T,
  init?: ResponseInit,
): NextResponse<T & { requestId: string }> {
  const requestId = createRequestId()

  return NextResponse.json(
    {
      ...data,
      requestId,
    },
    {
      ...init,
      headers: {
        'x-request-id': requestId,
        ...init?.headers,
      },
    },
  )
}

export function apiError(
  code: string,
  message: string,
  status: number,
  details?: unknown,
): NextResponse<ApiErrorBody> {
  const requestId = createRequestId()

  return NextResponse.json(
    {
      code,
      message,
      requestId,
      ...(details === undefined ? {} : { details }),
    },
    {
      status,
      headers: {
        'x-request-id': requestId,
      },
    },
  )
}
