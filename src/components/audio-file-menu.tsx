'use client'

import { ChevronDown, Download, FileAudio, Upload } from 'lucide-react'
import { useState } from 'react'
import { createTtsBulkExportJobAction } from '@/app/dashboard/actions/tts'
import { CrudSheet } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import type { useTtsImportUpload } from '@/components/tts-import-upload'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { LoadingButton } from '@/components/ui/loading-button'
import type { TtsBulkExportScope } from '@/modules/content/tts/export-contracts'

/** Audio package export of the filtered list and, with direct upload, package import. */
export function AudioFileMenu({
  bulkExportScope,
  canImport,
  importUpload,
}: {
  bulkExportScope: TtsBulkExportScope
  canImport: boolean
  importUpload: ReturnType<typeof useTtsImportUpload>
}) {
  const [exportOpen, setExportOpen] = useState(false)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="outline" disabled={importUpload.uploading} />}
        >
          <FileAudio aria-hidden="true" data-icon="inline-start" />
          {importUpload.uploading
            ? importUpload.progress === null
              ? '准备上传…'
              : `上传 ${importUpload.progress}%`
            : '音频文件'}
          <ChevronDown aria-hidden="true" data-icon="inline-end" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setExportOpen(true)}>
            <Download aria-hidden="true" />
            导出筛选结果
          </DropdownMenuItem>
          {canImport ? (
            <DropdownMenuItem onClick={importUpload.choose}>
              <Upload aria-hidden="true" />
              导入配音包
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {canImport ? importUpload.input : null}
      <CrudSheet
        action={createTtsBulkExportJobAction}
        title="批量导出筛选结果"
        description="导出当前筛选范围内的内容版本。完成后可在导入 / 导出记录中下载。"
        open={exportOpen}
        onOpenChange={setExportOpen}
      >
        {({ state, formAction, pending }) => (
          <SheetForm
            action={formAction}
            actions={
              <LoadingButton type="submit" loading={pending} loadingLabel="正在提交…">
                创建导出任务
              </LoadingButton>
            }
          >
            <input type="hidden" name="bulkExportQuery" value={bulkExportScope.query ?? ''} />
            <input type="hidden" name="bulkExportArchived" value={bulkExportScope.archived} />
            {bulkExportScope.purposeId ? (
              <input type="hidden" name="bulkExportPurposeId" value={bulkExportScope.purposeId} />
            ) : null}
            {bulkExportScope.themeId ? (
              <input type="hidden" name="bulkExportThemeId" value={bulkExportScope.themeId} />
            ) : null}
            <p className="text-sm text-muted-foreground">此操作覆盖全部筛选结果，不限于当前页。</p>
            {state.error ? (
              <Alert variant="destructive">
                <AlertDescription>{state.error}</AlertDescription>
              </Alert>
            ) : null}
          </SheetForm>
        )}
      </CrudSheet>
    </>
  )
}
