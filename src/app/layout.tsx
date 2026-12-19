import type { Metadata } from 'next'
import Script from 'next/script'
import { getSystemTimeZone } from '@/lib/business-calendar'
import '@/styles/globals.css'
import { Toaster } from '@/components/ui/sonner'
import { getAdminThemePref } from '@/lib/admin-theme'
import { themeInitScript } from '@/lib/admin-theme-script'

export const metadata: Metadata = {
  title: {
    default: 'Edition Loom',
    template: '%s · Edition Loom',
  },
  description: 'Content Operations Studio for controlled content generation, review, and release.',
}

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const themePref = await getAdminThemePref()

  return (
    <html
      lang="zh-CN"
      data-system-time-zone={getSystemTimeZone()}
      className={themePref === 'dark' ? 'dark' : undefined}
      suppressHydrationWarning
    >
      <body>
        <Script
          id="ctxa-theme-init"
          strategy="beforeInteractive"
          // biome-ignore lint/security/noDangerouslySetInnerHtml: 主题防闪烁脚本必须内联在 hydration 前执行，内容为仓库内静态常量
          dangerouslySetInnerHTML={{ __html: themeInitScript }}
        />
        {children}
        <Toaster />
      </body>
    </html>
  )
}
