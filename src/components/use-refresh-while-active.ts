'use client'

import { useRouter } from 'next/navigation'
import { useEffect } from 'react'

/**
 * Re-reads the page's server data while background work is queued or running and the page is
 * visible; it stops by itself once the server no longer reports active work.
 */
export function useRefreshWhileActive(active: boolean, intervalMs = 5_000) {
  const router = useRouter()
  useEffect(() => {
    if (!active) return
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh()
    }, intervalMs)
    return () => window.clearInterval(interval)
  }, [active, intervalMs, router])
}
