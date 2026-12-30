'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  completeTtsImportUploadAction,
  prepareTtsImportUploadAction,
  signTtsImportPartAction,
} from '@/app/dashboard/actions/tts'
import {
  TTS_IMPORT_ARCHIVE_LIMIT_MESSAGE,
  TTS_IMPORT_MAX_ARCHIVE_BYTES,
} from '@/modules/content/tts/import-policy'
import {
  fingerprintTransferFile,
  uploadMissingTransferParts,
} from '@/modules/content-transfer/browser-upload'

/** File picker and upload flow for a TTS import package; `choose` opens the picker. */
export function useTtsImportUpload(): {
  input: React.ReactElement
  choose: () => void
  uploading: boolean
  progress: number | null
  activeJobId: string | null
} {
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [activeJobId, setActiveJobId] = useState<string | null>(null)

  async function upload(file: File): Promise<void> {
    setUploading(true)
    try {
      if (!file.name.toLocaleLowerCase('en-US').endsWith('.zip')) {
        throw new Error('请选择 ZIP 格式的配音包')
      }
      if (file.size < 1 || file.size > TTS_IMPORT_MAX_ARCHIVE_BYTES) {
        throw new Error(TTS_IMPORT_ARCHIVE_LIMIT_MESSAGE)
      }
      const fingerprint = await fingerprintTransferFile(file)
      const prepared = await prepareTtsImportUploadAction({
        fileName: file.name,
        byteSize: file.size,
        fingerprint,
      })
      if (!prepared.ok) throw new Error(prepared.error)
      setActiveJobId(prepared.importJobId)
      if (prepared.uploaded) {
        await uploadMissingTransferParts(
          file,
          prepared.uploaded,
          async (part) => {
            const access = await signTtsImportPartAction(prepared.importJobId, part)
            if (!access.ok) throw new Error(access.error)
            return access.url
          },
          (sent) => setProgress(Math.floor((sent / file.size) * 100)),
        )
      }
      const completed = await completeTtsImportUploadAction(prepared.importJobId)
      if (!completed.ok) throw new Error(completed.error)
      toast.success('导入包已上传，正在后台校验音频')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '音频导入失败，请重试')
    } finally {
      setUploading(false)
      setProgress(null)
      setActiveJobId(null)
      router.refresh()
      if (inputRef.current) inputRef.current.value = ''
    }
  }

  return {
    input: (
      <input
        ref={inputRef}
        type="file"
        accept="application/zip,.zip"
        className="sr-only"
        aria-label="选择 ZIP 配音包"
        disabled={uploading}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void upload(file)
        }}
      />
    ),
    choose: () => inputRef.current?.click(),
    uploading,
    progress,
    activeJobId,
  }
}
