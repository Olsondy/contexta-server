import type { Metadata } from 'next'
import { LoginForm } from '@/app/login/login-form'
import { BeianFooter } from '@/components/beian-footer'
import { BrandMark } from '@/components/brand-mark'
import { LoomAmbientBackdrop } from '@/components/loom-ambient-backdrop'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export const metadata: Metadata = {
  title: '登录',
}

export default function AdminLoginPage() {
  return (
    <div className="relative flex min-h-dvh flex-col justify-between">
      <LoomAmbientBackdrop />

      <main className="relative z-10 flex flex-1 items-center justify-center p-4">
        <div className="grid w-full max-w-md gap-8 lg:max-w-6xl lg:grid-cols-[minmax(0,1fr)_26rem] lg:gap-12">
          <section className="hidden flex-col justify-center lg:flex" aria-labelledby="login-intro">
            <div data-slot="login-rise" className="mb-8 flex items-center gap-2">
              <span
                data-slot="admin-brand-mark"
                className="flex size-8 items-center justify-center"
              >
                <BrandMark />
              </span>
              <div>
                <p className="font-brand text-lg leading-tight font-bold">Edition Loom</p>
                <p className="text-xs text-muted-foreground">Content Operations Studio</p>
              </div>
            </div>
            <p
              id="login-intro"
              data-slot="login-rise"
              className="[--enter-delay:90ms] whitespace-nowrap text-3xl font-semibold tracking-tight"
            >
              欢迎使用 Edition Loom 内容运营系统
            </p>
          </section>

          <section
            data-slot="login-rise"
            className="[--enter-delay:180ms]"
            aria-labelledby="login-title"
          >
            <Card className="relative z-10 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]">
              <CardHeader className="gap-2">
                <CardTitle className="text-2xl font-semibold tracking-tight">
                  <h1 id="login-title">欢迎回来</h1>
                </CardTitle>
                <CardDescription className="text-base">使用邮箱和密码继续。</CardDescription>
              </CardHeader>
              <CardContent>
                <LoginForm />
              </CardContent>
            </Card>
          </section>
        </div>
      </main>

      <BeianFooter className="relative z-10 py-6" />
    </div>
  )
}
