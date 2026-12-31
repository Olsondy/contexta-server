'use client'

import { useRouter } from 'next/navigation'
import { type RefObject, useEffect, useId, useState } from 'react'
import { toast } from 'sonner'
import { summarizeAudioPackageExportAction } from '@/app/dashboard/actions/tts'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { LoadingButton } from '@/components/ui/loading-button'
import { adminFetch } from '@/modules/auth/admin-fetch'
import type { TtsContentSlotKey } from '@/modules/content/generation/tts-capabilities'
import {
  AUDIO_PACKAGE_DIRECT_LIMIT,
  type AudioPackageOverview,
  type AudioPackageScope,
  audioPackageKinds,
} from '@/modules/content/tts/audio-package-scope'

export function AudioPackageExportDialog({
  scope,
  onClose,
  finalFocus,
}: {
  scope: AudioPackageScope
  onClose: () => void
  finalFocus: RefObject<HTMLButtonElement | null>
}) {
  // Freeze the dialog's scope until confirmation, even when a polling refresh updates the table.
  const [openedScope] = useState(scope)
  const [overview, setOverview] = useState<AudioPackageOverview | null>(null)
  const [selected, setSelected] = useState<TtsContentSlotKey[]>([])
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const summaryId = useId()
  const router = useRouter()

  useEffect(() => {
    let mounted = true
    summarizeAudioPackageExportAction(openedScope)
      .then((result) => {
        if (!mounted) return
        if (!result.ok) {
          setError(result.error)
          return
        }
        setOverview(result.overview)
        setSelected(
          result.overview.britishDefault
            ? ['word.pronunciation.us', 'word.pronunciation.uk', 'card.reading']
            : ['word.pronunciation.us', 'card.reading'],
        )
      })
      .catch(() => {
        if (mounted) setError('待配音文本暂时无法统计。')
      })
    return () => {
      mounted = false
    }
  }, [openedScope])

  const total = overview ? selected.reduce((sum, kind) => sum + overview.counts[kind], 0) : 0
  const archivedOnly = openedScope.kind === 'word_filter' && openedScope.archived === 'archived'

  async function confirm() {
    setPending(true)
    setError(null)
    try {
      const response = await adminFetch('/dashboard/tts-packages/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: openedScope, kinds: selected }),
      })
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as { message?: string } | null
        throw new Error(result?.message ?? '待配音文本暂时无法导出。')
      }
      if (response.status === 202) {
        toast.success('正在后台准备配音包。完成后可在「配音包记录」下载。')
        router.refresh()
      } else {
        const url = URL.createObjectURL(await response.blob())
        const link = document.createElement('a')
        link.href = url
        link.download =
          response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/u)?.[1] ??
          'contexta-audio.zip'
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
      }
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '待配音文本暂时无法导出。')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <DialogContent finalFocus={finalFocus} showCloseButton={false} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>导出待配音文本</DialogTitle>
          <DialogDescription>
            {archivedOnly
              ? '已归档词条不参与导出'
              : openedScope.kind === 'selection'
                ? `范围：已选 ${overview?.words ?? openedScope.wordIds.length} 个词条`
                : `范围：当前筛选结果${overview ? `，${overview.words} 个词条（所有页）` : '（所有页）'}`}
          </DialogDescription>
        </DialogHeader>
        {!archivedOnly && overview ? (
          <fieldset
            aria-label="音频种类"
            aria-describedby={summaryId}
            disabled={pending}
            className="divide-y"
          >
            {audioPackageKinds.map(({ key, label }) => (
              <label
                key={key}
                htmlFor={`${summaryId}-${key}`}
                className="flex min-h-10 cursor-pointer items-center justify-between gap-4 py-2 pointer-coarse:min-h-11"
              >
                <span className="flex items-center gap-3">
                  <Checkbox
                    id={`${summaryId}-${key}`}
                    checked={selected.includes(key)}
                    onCheckedChange={(checked) =>
                      setSelected((current) =>
                        checked ? [...current, key] : current.filter((kind) => kind !== key),
                      )
                    }
                  />
                  {label}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  缺 {overview.counts[key]} 条
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {!archivedOnly ? (
          <p id={summaryId} role="status" className="text-sm text-muted-foreground">
            {!overview
              ? error
                ? null
                : '正在统计待配音文本…'
              : selected.length === 0
                ? '请选择要导出的音频种类。'
                : total === 0
                  ? '所选种类没有待配音的文本。'
                  : total <= AUDIO_PACKAGE_DIRECT_LIMIT
                    ? `共 ${total} 条，确认后直接下载。`
                    : `共 ${total} 条，将在后台打包。完成后可在「配音包记录」下载。`}
          </p>
        ) : null}
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={pending} />}>取消</DialogClose>
          <LoadingButton
            disabled={!total}
            loading={pending}
            loadingLabel="正在导出…"
            onClick={confirm}
          >
            导出
          </LoadingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
