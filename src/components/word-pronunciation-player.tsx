'use client'

import { AudioLines, Volume2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { WordPronunciationAudio } from '@/modules/content/tts/contracts'

const accentMarks: Record<WordPronunciationAudio['slotKey'], string> = {
  'word.pronunciation.us': '美',
  'word.pronunciation.uk': '英',
}

// One recording at a time across the table: starting another one stops the previous.
let playingElement: HTMLAudioElement | null = null

function PronunciationButton({ lemma, item }: { lemma: string; item: WordPronunciationAudio }) {
  const router = useRouter()
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  const tooltip = error ? '播放失败，请重试' : playing ? '暂停' : item.label
  return (
    <>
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
      >
        <track kind="captions" />
      </audio>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="xs"
              aria-label={`${playing ? '暂停' : '播放'} ${lemma} 的${item.label}`}
              className={error ? 'text-destructive' : 'text-muted-foreground'}
              onClick={async () => {
                const element = audio.current
                if (!element) return
                if (playing) {
                  element.pause()
                  return
                }
                if (playingElement && playingElement !== element) playingElement.pause()
                playingElement = element
                setError(false)
                try {
                  element.currentTime = 0
                  await element.play()
                } catch {
                  setError(true)
                  setPlaying(false)
                }
              }}
            />
          }
        >
          {playing ? (
            <AudioLines aria-hidden="true" data-slot="audio-wave" data-icon="inline-start" />
          ) : (
            <Volume2 aria-hidden="true" data-icon="inline-start" />
          )}
          {accentMarks[item.slotKey]}
        </TooltipTrigger>
        <TooltipContent side="bottom">{tooltip}</TooltipContent>
      </Tooltip>
    </>
  )
}

/** Plays a word's bound US / UK pronunciation from a list row. */
export function WordPronunciationPlayer({
  lemma,
  audio,
}: {
  lemma: string
  audio: WordPronunciationAudio[] | undefined
}) {
  if (!audio?.length) return <span className="text-muted-foreground">—</span>
  return (
    <span className="-mx-2 inline-flex items-center gap-0.5">
      {audio.map((item) => (
        <PronunciationButton key={item.slotKey} lemma={lemma} item={item} />
      ))}
    </span>
  )
}
