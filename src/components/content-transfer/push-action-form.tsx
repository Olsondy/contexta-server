'use client'

import { useRouter } from 'next/navigation'
import { type ReactNode, useActionState, useEffect } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { LoadingButton } from '@/components/ui/loading-button'

type State = { error?: string; success?: string }

export function PushActionForm({
  action,
  label,
  children,
}: {
  action: (state: State, form: FormData) => Promise<State>
  label: string
  children: ReactNode
}) {
  const [state, submit, pending] = useActionState(action, {})
  const router = useRouter()
  useEffect(() => {
    if (state.success) router.refresh()
  }, [state, router])
  return (
    <form action={submit} className="space-y-3">
      <fieldset disabled={pending} className="space-y-3">
        {children}
      </fieldset>
      {state.error && (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}
      {state.success && (
        <p role="status" className="text-sm">
          {state.success}
        </p>
      )}
      <LoadingButton type="submit" loading={pending} loadingLabel="正在处理…">
        {label}
      </LoadingButton>
    </form>
  )
}
