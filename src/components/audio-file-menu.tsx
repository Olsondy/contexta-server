'use client'

import {
  AudioLines,
  ChevronDown,
  Download,
  FileAudio,
  History,
  Upload,
  Volume2,
} from 'lucide-react'
import { Fragment, type RefObject } from 'react'
import type { AudioMenuAction, AudioMenuItem } from '@/components/audio-menu-items'
import type { useTtsImportUpload } from '@/components/tts-import-upload'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const icons = {
  fill: Volume2,
  replace: AudioLines,
  export: Download,
  import: Upload,
  records: History,
}

export function AudioFileMenu({
  items,
  importUpload,
  triggerRef,
  onSelect,
}: {
  items: AudioMenuItem[]
  importUpload: ReturnType<typeof useTtsImportUpload>
  triggerRef: RefObject<HTMLButtonElement | null>
  onSelect: (action: Exclude<AudioMenuAction, 'import'>) => void
}) {
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="音频"
          render={<Button ref={triggerRef} variant="outline" />}
        >
          <FileAudio aria-hidden="true" data-icon="inline-start" />
          音频
          <ChevronDown aria-hidden="true" data-icon="inline-end" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {items.map(({ action, label, reason }, index) => {
            const Icon = icons[action]
            return (
              <Fragment key={action}>
                {action === 'export' && index > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  disabled={Boolean(reason) || (action === 'import' && importUpload.uploading)}
                  onClick={() => (action === 'import' ? importUpload.choose() : onSelect(action))}
                >
                  <Icon aria-hidden="true" />
                  {label}
                  {reason ? <span className="ml-auto pl-3">{reason}</span> : null}
                </DropdownMenuItem>
              </Fragment>
            )
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      {items.some(({ action }) => action === 'import') ? importUpload.input : null}
    </>
  )
}
