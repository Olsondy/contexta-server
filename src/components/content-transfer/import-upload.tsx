'use client'

import { Copy, Upload } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import {
  beginContentCheckAction,
  finishContentUploadAction,
  resumeContentUploadAction,
  signContentUploadPartAction,
  startContentUploadAction,
} from '@/app/dashboard/actions/content-import'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress'
import {
  fingerprintTransferFile,
  uploadMissingTransferParts,
} from '@/modules/content-transfer/browser-upload'
import { formatExportSize } from '@/modules/content-transfer/contracts'
import {
  importHistoryPath,
  maxTransferParts,
  transferPartBytes,
} from '@/modules/content-transfer/import-contracts'

function result<T>(value: { data?: T; error?: string }): T {
  if (value.data === undefined) throw new Error(value.error ?? '无法处理内容包。')
  return value.data
}

export function ImportUpload({ existing }: { existing?: { id: string; filename: string } }) {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  const identity = useRef<{ file: File; fingerprint: string } | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [status, setStatus] = useState<'reading' | 'uploading' | 'paused' | 'idle'>('idle')
  const [packageId, setPackageId] = useState(existing?.id)
  const [sent, setSent] = useState(0)
  const [error, setError] = useState('')

  // Leaving the page pauses the transfer, so a finished upload never navigates another page.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      active.current?.abort()
    }
  }, [])

  async function send(selected: File) {
    if (active.current) return
    if (
      !/\.ctxa$/iu.test(selected.name) ||
      !selected.size ||
      selected.size > transferPartBytes * maxTransferParts
    ) {
      setError('请选择有效的 .ctxa 内容包。')
      return
    }
    const controller = new AbortController()
    active.current = controller
    setFile(selected)
    setError('')
    setStatus('reading')
    try {
      const fingerprint =
        identity.current?.file === selected
          ? identity.current.fingerprint
          : await fingerprintTransferFile(selected, controller.signal)
      identity.current = { file: selected, fingerprint }
      controller.signal.throwIfAborted()
      const metadata = { filename: selected.name, size: selected.size, fingerprint }
      const id = packageId ?? result(await startContentUploadAction(metadata)).packageId
      setPackageId(id)
      const resume = result(await resumeContentUploadAction(id, metadata))
      if (!resume.received && resume.uploaded) {
        setStatus('uploading')
        await uploadMissingTransferParts(
          selected,
          resume.uploaded,
          async (part) => result(await signContentUploadPartAction(id, part)).url,
          setSent,
          controller.signal,
        )
      }
      controller.signal.throwIfAborted()
      result(await finishContentUploadAction(id))
      if (!mounted.current) return
      router.replace(`${importHistoryPath}/${id}`)
      router.refresh()
    } catch (error) {
      setStatus('paused')
      setError(
        controller.signal.aborted
          ? '传输已暂停，可以继续传输。'
          : error instanceof TypeError
            ? '网络连接中断，可以继续传输。'
            : error instanceof Error
              ? error.message
              : '上传未完成，可以继续传输。',
      )
    } finally {
      active.current = null
    }
  }

  const busy = status === 'reading' || status === 'uploading'
  return (
    <Card>
      <input
        ref={input}
        className="hidden"
        type="file"
        accept=".ctxa"
        aria-label="选择内容包"
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (selected) void send(selected)
        }}
      />
      {file ? (
        <>
          <CardHeader>
            <CardTitle className="wrap-anywhere">{file.name}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Progress tone="accent" value={(sent / file.size) * 100}>
              <ProgressLabel>
                {status === 'reading'
                  ? '正在读取内容包…'
                  : `${formatExportSize(sent)} / ${formatExportSize(file.size)}`}
              </ProgressLabel>
              <ProgressValue />
            </Progress>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </CardContent>
          <CardFooter className="justify-between gap-2">
            {busy ? (
              <Button variant="outline" onClick={() => active.current?.abort()}>
                暂停传输
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  onClick={() => {
                    if (!existing) {
                      setPackageId(undefined)
                      setSent(0)
                    }
                    input.current?.click()
                  }}
                >
                  重新选择
                </Button>
                <Button onClick={() => void send(file)}>继续传输</Button>
              </>
            )}
          </CardFooter>
        </>
      ) : (
        <CardContent
          className="m-4 flex min-h-52 flex-col items-center justify-center gap-4 rounded-lg border border-dashed"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault()
            const selected = event.dataTransfer.files[0]
            if (selected) void send(selected)
          }}
        >
          <Upload aria-hidden="true" className="size-6 text-muted-foreground" />
          <p className="font-medium">
            {existing ? `重新选择 ${existing.filename}` : '拖入或选择 .ctxa 内容包'}
          </p>
          <Button onClick={() => input.current?.click()}>选择内容包</Button>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </CardContent>
      )}
    </Card>
  )
}

export function RecheckImport({
  id,
  label,
  returnHref,
}: {
  id: string
  label: string
  returnHref?: string
}) {
  const router = useRouter()
  const [pending, transition] = useTransition()
  const [error, setError] = useState('')
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          transition(async () => {
            const response = await beginContentCheckAction(id)
            setError(response.error ?? '')
            if (response.data && returnHref) router.push(returnHref)
            else router.refresh()
          })
        }
      >
        {pending ? '正在开始…' : label}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export function CopyImportIssue({ issue }: { issue: string }) {
  const [status, setStatus] = useState('')
  return (
    <div className="flex items-center gap-2">
      <Button
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(issue)
            setStatus('已复制')
          } catch {
            setStatus('复制失败，请手动选取问题清单。')
          }
        }}
      >
        <Copy aria-hidden="true" data-icon="inline-start" />
        复制问题清单
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {status}
      </span>
    </div>
  )
}
