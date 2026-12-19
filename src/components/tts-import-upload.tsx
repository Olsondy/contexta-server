'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  completeTtsImportUploadAction,
  prepareTtsImportUploadAction,
} from '@/app/dashboard/actions/tts'
import { TTS_IMPORT_MAX_ARCHIVE_BYTES } from '@/modules/content/tts/import-policy'

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

/** File picker and upload flow for a TTS import package; `choose` opens the picker. */
export function useTtsImportUpload(): {
  input: React.ReactElement
  choose: () => void
  uploading: boolean
} {
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)

  async function upload(file: File): Promise<void> {
    setUploading(true)
    try {
      if (!file.name.toLocaleLowerCase('en-US').endsWith('.zip')) {
        throw new Error('请选择 ZIP 格式的 TTS 导入包')
      }
      if (file.size < 1 || file.size > TTS_IMPORT_MAX_ARCHIVE_BYTES) {
        throw new Error('TTS 导入包不能超过 64MB')
      }
      const sha256 = toHex(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))
      const prepared = await prepareTtsImportUploadAction({
        fileName: file.name,
        byteSize: file.size,
        sha256,
      })
      if (!prepared.ok) throw new Error(prepared.error)
      const response = await fetch(prepared.uploadUrl, {
        method: 'PUT',
        headers: prepared.headers,
        body: file,
      })
      if (!response.ok) throw new Error(`上传失败（HTTP ${response.status}）`)
      const completed = await completeTtsImportUploadAction(prepared.importJobId)
      if (!completed.ok) throw new Error(completed.error)
      toast.success('导入包已上传，正在后台校验音频')
      router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '音频导入失败，请重试')
    } finally {
      setUploading(false)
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
        aria-label="选择 TTS ZIP 导入包"
        disabled={uploading}
        onChange={(event) => {
          const file = event.target.files?.[0]
          if (file) void upload(file)
        }}
      />
    ),
    choose: () => inputRef.current?.click(),
    uploading,
  }
}
