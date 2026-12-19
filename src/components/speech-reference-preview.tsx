'use client'

import { Music, Pause, Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from '@/components/ui/attachment'
import { Button } from '@/components/ui/button'
import { LoadingButton } from '@/components/ui/loading-button'
import { adminFetch } from '@/modules/auth/admin-fetch'
import { referencePreviewText } from '@/modules/content/tts/reference-preview-contract'
import type { SpeechPreset } from '@/modules/content/tts/speech-presets'

export function SpeechReferencePreview({
  preset,
  providerVersionId,
  referenceAssetId,
  disabled,
  onBusy,
  onBeforePreview,
  referencePlaying,
}: {
  preset: SpeechPreset
  providerVersionId?: string
  referenceAssetId: string
  disabled: boolean
  onBusy: (busy: boolean) => void
  onBeforePreview: () => void
  referencePlaying: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const controller = useRef<AbortController | null>(null)
  const objectUrl = useRef<string | null>(null)
  const [confirmation, setConfirmation] = useState(false)
  const [pending, setPending] = useState(false)
  const [url, setUrl] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  useEffect(
    () => () => {
      controller.current?.abort()
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
    },
    [],
  )
  useEffect(() => {
    if (referencePlaying) audio.current?.pause()
  }, [referencePlaying])

  async function preview() {
    if (controller.current || disabled) return
    const form = trigger.current?.form
    if (!form) return
    const fields = new FormData(form)
    const credentials = String(fields.get('credentials') ?? '').trim()
    const referenceText = String(fields.get('referenceText') ?? '').trim()
    const synthesisModel = String(fields.get('synthesisModel') ?? '').trim()
    setConfirmation(false)
    setError('')
    if (!providerVersionId && !credentials) {
      setError('请先填写访问凭证，再测试试听')
      return
    }
    if (preset.referenceText && !referenceText) {
      setError('请先填写参考音频的原文，再测试试听')
      return
    }
    audio.current?.pause()
    setPlaying(false)
    onBeforePreview()
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
    objectUrl.current = null
    setUrl(null)
    const request = new AbortController()
    controller.current = request
    setPending(true)
    onBusy(true)
    try {
      const response = await adminFetch('/dashboard/tts-references/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          presetId: preset.id,
          referenceAssetId,
          confirmed: true,
          ...(providerVersionId ? { providerVersionId } : { credentials }),
          ...(preset.referenceText ? { referenceText } : {}),
          ...(synthesisModel ? { synthesisModel } : {}),
        }),
        signal: request.signal,
      })
      if (!response.ok) {
        const result = await response.json()
        throw new Error(typeof result.error === 'string' ? result.error : '试听生成失败，请重试')
      }
      const blob = await response.blob()
      if (request.signal.aborted) return
      if (!blob.size || !['audio/wav', 'audio/mpeg'].includes(blob.type))
        throw new Error('未收到有效的试听音频，请重试')
      objectUrl.current = URL.createObjectURL(blob)
      setUrl(objectUrl.current)
    } catch (failure) {
      if (!request.signal.aborted)
        setError(
          failure instanceof Error
            ? failure.message
            : '试听生成失败；重试会再次发起请求，可能产生费用。',
        )
    } finally {
      if (!request.signal.aborted) {
        controller.current = null
        setPending(false)
        onBusy(false)
      }
    }
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <LoadingButton
          ref={trigger}
          type="button"
          variant="outline"
          size="sm"
          loading={pending}
          loadingLabel="正在生成克隆试听…"
          disabled={disabled}
          onClick={() => setConfirmation(true)}
        >
          测试试听
        </LoadingButton>
        <p className="text-sm text-muted-foreground" role="status">
          {pending ? '正在生成克隆试听…' : '使用参考音频生成一段英文，可能产生费用。'}
        </p>
      </div>
      <AlertDialog open={confirmation} onOpenChange={setConfirmation}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>生成克隆试听？</AlertDialogTitle>
            <AlertDialogDescription>
              将参考音频发送给{preset.name}
              ，发起一次合成请求，可能产生费用，按供应商计费规则收取。每次重新测试都会再次发起请求。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="text-sm">{referencePreviewText}</p>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <Button type="button" onClick={() => void preview()}>
              确认并生成
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {url ? (
        <>
          <Attachment className="w-full">
            <AttachmentMedia>
              <Music aria-hidden="true" />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>克隆试听结果</AttachmentTitle>
              <AttachmentDescription>{referencePreviewText}</AttachmentDescription>
            </AttachmentContent>
            <AttachmentActions>
              <AttachmentAction
                type="button"
                size="sm"
                aria-label={playing ? '暂停克隆结果' : '试听克隆结果'}
                onClick={async () => {
                  const player = audio.current
                  if (!player) return
                  if (playing) {
                    player.pause()
                    return
                  }
                  setError('')
                  onBeforePreview()
                  try {
                    await player.play()
                  } catch {
                    setError('音频播放失败，请重新试听')
                  }
                }}
              >
                {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
                {playing ? '暂停' : '试听'}
              </AttachmentAction>
            </AttachmentActions>
          </Attachment>
          {/* biome-ignore lint/a11y/useMediaCaption: This is an audio-only TTS preview; the sample text is shown alongside it. */}
          <audio
            ref={audio}
            className="hidden"
            aria-label="克隆结果试听"
            src={url}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onError={() => setError('试听音频读取失败，请重新测试')}
          />
        </>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
