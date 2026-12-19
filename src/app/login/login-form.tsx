'use client'

import { useActionState, useState } from 'react'
import { loginAdmin } from '@/app/dashboard/actions'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import type { LoginActionState } from '@/modules/auth/service'

const initialState: LoginActionState = {}

export function LoginForm() {
  const [state, formAction, pending] = useActionState(loginAdmin, initialState)
  const [email, setEmail] = useState('')

  return (
    <form action={formAction} noValidate className="flex flex-col gap-6">
      {state.error ? (
        <Alert variant="destructive">
          <AlertTitle>登录失败</AlertTitle>
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}

      <Field>
        <FieldLabel htmlFor="email">邮箱</FieldLabel>
        <Input
          id="email"
          name="email"
          type="email"
          className="h-12 px-3.5 md:h-12 md:text-base pointer-coarse:h-12"
          autoComplete="username"
          placeholder="name@contexta.local"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={state.fieldErrors?.email ? true : undefined}
          aria-describedby={state.fieldErrors?.email ? 'email-error' : undefined}
          required
        />
        <FieldError id="email-error">{state.fieldErrors?.email?.[0]}</FieldError>
      </Field>

      <Field>
        <FieldLabel htmlFor="password">密码</FieldLabel>
        <Input
          id="password"
          name="password"
          type="password"
          className="h-12 px-3.5 md:h-12 md:text-base pointer-coarse:h-12"
          autoComplete="current-password"
          aria-invalid={state.fieldErrors?.password ? true : undefined}
          aria-describedby={state.fieldErrors?.password ? 'password-error' : undefined}
          required
        />
        <FieldError id="password-error">{state.fieldErrors?.password?.[0]}</FieldError>
      </Field>

      <LoadingButton
        type="submit"
        loading={pending}
        loadingLabel="验证中"
        className="mt-2 h-12 text-base after:inset-0 pointer-coarse:after:inset-0"
      >
        登录
      </LoadingButton>
    </form>
  )
}
