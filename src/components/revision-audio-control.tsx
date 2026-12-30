'use client'

import { AudioLines, Volume2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { RevisionAudioItem } from '@/modules/content/tts/contracts'

const statusLabels = {
  missing: '无音频',
  stale: '音频待更新',
  pending: '等待生成',
  running: '生成中',
  succeeded: '可试听',
  failed: '生成失败',
  unavailable: '文件不可用',
} as const

/** Plays the authenticated asset associated with this exact content slot. */
export function RevisionAudioControl({
  item,
  label = '试听',
}: {
  item?: Pick<RevisionAudioItem, 'status' | 'playbackPath' | 'label'>
  label?: string
}) {
  const router = useRouter()
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  if (!item) return null
  if (item.status !== 'succeeded' || !item.playbackPath)
    return (
      <Badge variant="status">
        <BadgeDot
          tone={
            item.status === 'failed' || item.status === 'unavailable'
              ? 'destructive'
              : item.status === 'running'
                ? 'accent'
                : item.status === 'missing' || item.status === 'stale'
                  ? 'warning'
                  : 'neutral'
          }
          active={item.status === 'running' || item.status === 'pending'}
        />
        <BadgeLabel>{statusLabels[item.status]}</BadgeLabel>
      </Badge>
    )
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <audio
        ref={audio}
        src={item.playbackPath}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => {
          setError(true)
          setPlaying(false)
          // Media elements hide HTTP status; refresh rechecks the admin session on the server.
          router.refresh()
        }}
        aria-label={item.label}
      >
        <track kind="captions" />
      </audio>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label={`${playing ? '暂停' : '播放'}${item.label}`}
              onClick={async () => {
                if (!audio.current) return
                if (playing) {
                  audio.current.pause()
                  return
                }
                setError(false)
                try {
                  await audio.current.play()
                } catch {
                  setError(true)
                  setPlaying(false)
                }
              }}
            />
          }
        >
          {playing ? (
            // The moving bars show that sound is playing; pressing the button pauses it.
            <AudioLines aria-hidden="true" data-slot="audio-wave" className="size-5" />
          ) : (
            <Volume2 aria-hidden="true" className="size-5" />
          )}
        </TooltipTrigger>
        <TooltipContent side="bottom">{playing ? '暂停' : label}</TooltipContent>
      </Tooltip>
      {error ? (
        <span role="status" className="text-xs text-destructive">
          播放失败，请重试
        </span>
      ) : null}
    </span>
  )
}

export function RevisionAudioRefresh({ active }: { active: boolean }) {
  const router = useRouter()
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => router.refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [active, router])
  return null
}
