'use client'

import { RefreshCw } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { useRefreshWhileActive } from '@/components/use-refresh-while-active'
import { exportDownloadPath } from '@/modules/content-transfer/contracts'

export function ExportPolling({ active }: { active: boolean }) {
  useRefreshWhileActive(active, 2_000)
  return null
}

export function RefreshExports() {
  const router = useRouter()
  const [pending, transition] = useTransition()
  return (
    <Button variant="outline" disabled={pending} onClick={() => transition(() => router.refresh())}>
      <RefreshCw aria-hidden="true" data-icon="inline-start" />
      {pending ? '正在刷新…' : '刷新'}
    </Button>
  )
}

export function AutoDownloadExport({ id }: { id: string }) {
  const link = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    const url = new URL(window.location.href)
    if (url.searchParams.get('download') !== '1') return
    url.searchParams.delete('download')
    window.history.replaceState(null, '', url)
    link.current?.click()
  }, [])
  return (
    <a ref={link} href={exportDownloadPath(id)} download hidden>
      下载文件
    </a>
  )
}
