'use client'

import { Check } from 'lucide-react'
import { type ReactNode, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { FieldError, FieldLegend, FieldSet } from '@/components/ui/field'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { WordbookCoverImage } from '@/components/wordbook-cover-image'
import { cn } from '@/lib/utils'
import {
  getWordbookCoverPreset,
  type WordbookCoverPresetKey,
  wordbookCoverPresets,
} from '@/modules/content/wordbook-cover-presets'

export function WordbookCoverPicker({
  defaultValue,
  pending,
  error,
  children,
}: {
  defaultValue: WordbookCoverPresetKey
  pending: boolean
  error?: string
  children?: ReactNode
}) {
  const id = useId()
  const [selectedKey, setSelectedKey] = useState(defaultValue)
  const [expanded, setExpanded] = useState(false)
  const selected = getWordbookCoverPreset(selectedKey)

  return (
    <FieldSet disabled={pending} aria-describedby={error ? `${id}-error` : undefined}>
      <FieldLegend variant="label" className={children ? 'sr-only' : undefined}>
        {children ? '词本信息' : '封面'}
      </FieldLegend>
      <input type="hidden" name="coverPresetKey" value={selectedKey} />
      <input type="hidden" name="expectedCoverPresetKey" value={defaultValue} />
      <div
        className={cn(
          children
            ? 'grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-5 sm:grid-cols-[7rem_minmax(0,1fr)]'
            : 'flex items-center gap-3',
        )}
      >
        <div className={children ? 'flex min-w-0 flex-col gap-3' : 'contents'}>
          <WordbookCoverImage cover={selected} className={children ? 'w-full' : undefined} />
          <div
            className={cn(
              'flex min-w-0 flex-col gap-2',
              children ? 'items-stretch' : 'flex-1 items-start',
            )}
          >
            <p
              className={cn(
                'text-sm wrap-anywhere',
                children && 'text-center text-muted-foreground',
              )}
              aria-live="polite"
            >
              {selected.label}
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              aria-expanded={expanded}
              aria-controls={`${id}-choices`}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? '收起封面' : '更换封面'}
            </Button>
          </div>
        </div>
        {children}
      </div>
      <div id={`${id}-choices`} hidden={!expanded}>
        {expanded ? (
          <div className="relative isolate grid grid-cols-2 gap-3 min-[360px]:grid-cols-3">
            <SlidingHighlight className="rounded-lg" />
            {wordbookCoverPresets.map((cover) => (
              <label
                key={cover.key}
                className="relative flex min-w-0 cursor-pointer flex-col gap-1.5"
              >
                <input
                  type="radio"
                  name={`${id}-choice`}
                  value={cover.key}
                  checked={selectedKey === cover.key}
                  onChange={() => setSelectedKey(cover.key)}
                  disabled={pending}
                  className="peer sr-only"
                  aria-invalid={Boolean(error)}
                />
                <span
                  data-highlight-item=""
                  className="block rounded-lg border border-transparent p-1 transition-colors duration-100 peer-checked:border-accent peer-focus-visible:ring-3 peer-focus-visible:ring-ring/50 peer-disabled:opacity-50 motion-reduce:transition-none"
                >
                  <WordbookCoverImage cover={cover} className="w-full" />
                </span>
                <span className="text-center text-sm">{cover.label}</span>
                <span
                  className="flex min-h-5 items-center justify-center gap-1 text-xs text-accent"
                  aria-hidden="true"
                >
                  {selectedKey === cover.key ? (
                    <>
                      <Check className="size-3" />
                      已选择
                    </>
                  ) : null}
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </div>
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </FieldSet>
  )
}
