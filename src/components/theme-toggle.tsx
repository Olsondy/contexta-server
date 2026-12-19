'use client'

import { Monitor, Moon, Sun } from 'lucide-react'
import { useEffect, useState } from 'react'
import { ADMIN_THEME_COOKIE, type AdminThemePref, adminThemeValues } from '@/lib/admin-theme-config'
import { cn } from '@/lib/utils'

const THEME_COOKIE_MAX_AGE = 60 * 60 * 24 * 365

const options: Array<{ value: AdminThemePref; label: string; icon: typeof Monitor }> = [
  { value: 'system', label: '跟随系统', icon: Monitor },
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
]

function readClientPref(): AdminThemePref {
  if (typeof document === 'undefined') return 'system'
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${ADMIN_THEME_COOKIE}=([^;]+)`))
  const value = match?.[1]
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system'
}

/**
 * 用户菜单中的三档主题分段切换器。
 * 滑动指示面表达当前档位，原生 radio 保留 radiogroup 语义与方向键导航。
 */
export function ThemeToggle() {
  const [pref, setPref] = useState<AdminThemePref>('system')
  const activeIndex = adminThemeValues.indexOf(pref)

  useEffect(() => {
    setPref(readClientPref())
  }, [])

  function select(value: AdminThemePref) {
    // biome-ignore lint/suspicious/noDocumentCookie: 主题偏好必须跨请求持久化，Cookie Store API 尚未全平台可用
    document.cookie = `${ADMIN_THEME_COOKIE}=${value}; path=/; max-age=${THEME_COOKIE_MAX_AGE}; samesite=lax`
    setPref(value)
    const dark =
      value === 'dark' ||
      (value === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.classList.toggle('dark', dark)
  }

  return (
    <fieldset
      data-slot="theme-toggle"
      data-orientation="horizontal"
      className="relative m-0 ml-auto grid h-7 w-24 shrink-0 grid-cols-3 rounded-lg border-0 bg-muted p-0.5 max-md:h-12 max-md:w-36 pointer-coarse:h-12 pointer-coarse:w-36"
    >
      <legend className="sr-only">主题</legend>
      <span
        data-slot="theme-toggle-indicator"
        aria-hidden="true"
        className="absolute top-0.5 bottom-0.5 left-0.5 rounded-md bg-background shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none"
        style={{
          width: 'calc((100% - 0.25rem) / 3)',
          transform: `translateX(${activeIndex * 100}%)`,
        }}
      />
      {options.map((option) => {
        const Icon = option.icon
        const active = option.value === pref
        return (
          <label
            key={option.value}
            title={option.label}
            className={cn(
              'relative z-10 flex h-6 w-full cursor-pointer items-center justify-center rounded-md transition-colors duration-150 select-none max-md:h-11 pointer-coarse:h-11 motion-reduce:transition-none',
              'has-focus-visible:ring-2 has-focus-visible:ring-ring',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <input
              type="radio"
              name="ctxa-admin-theme"
              value={option.value}
              checked={active}
              onChange={() => select(option.value)}
              aria-label={option.label}
              className="sr-only"
            />
            <Icon aria-hidden="true" className="size-4" />
          </label>
        )
      })}
    </fieldset>
  )
}
