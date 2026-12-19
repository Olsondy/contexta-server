'use client'

import { X } from 'lucide-react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import {
  type AudioKind,
  type BatchAudioOptions,
  type BatchAudioSelection,
  defaultAudioKinds,
} from '@/modules/content/tts/batch-audio-selection'
import { accentVoicesSettingsPath, audioAccents } from '@/modules/system-parameters/registry'

export const audioKindLabels: Record<AudioKind, string> = {
  word: '单词',
  reading: '阅读',
  question: '题目',
}

export function AgentProposalAudioFields({
  options,
  selection,
  disabled,
  onChange,
}: {
  options: BatchAudioOptions | null
  selection: BatchAudioSelection
  disabled: boolean
  onChange: (selection: BatchAudioSelection) => void
}) {
  const enabled = selection.enabled && Boolean(options)
  const available = audioAccents.flatMap(({ key, label }) => {
    const voice = options?.accents[key]
    return voice ? [{ key, label, title: `${label} · ${voice.voiceName}` }] : []
  })
  const addable = available.filter(({ key }) => !selection.accents[key])
  return (
    <fieldset className="mt-4 space-y-3" aria-label="本批音频">
      <div className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          <span className="text-sm font-medium">音频</span>
          {options ? (
            <>
              <span className="min-w-0 wrap-anywhere text-sm text-muted-foreground">
                {options.providerName}
              </span>
              <Link
                href={accentVoicesSettingsPath}
                className="ml-auto text-sm text-accent underline-offset-4 hover:underline"
              >
                音色参数
              </Link>
            </>
          ) : null}
        </div>
        <Switch
          aria-label="音频"
          checked={enabled}
          disabled={disabled || !options}
          onCheckedChange={(value) => onChange({ ...selection, enabled: value })}
        />
      </div>
      {!options ? (
        <p className="text-sm text-muted-foreground">
          当前没有启用的语音服务，本批只生成文本，音频可在设置后补全。
        </p>
      ) : null}
      {enabled ? (
        <div className="space-y-2">
          {available.map(({ key, label, title }) => {
            const chosen = selection.accents[key]
            if (!chosen) return null
            const kinds = Object.keys(defaultAudioKinds[key]) as AudioKind[]
            return (
              <fieldset
                key={key}
                aria-label={`${label}音频`}
                className="space-y-2 rounded-lg border px-3 py-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <p className="min-w-0 wrap-anywhere text-sm font-medium">{title}</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`移除${label}`}
                    disabled={disabled}
                    onClick={() => {
                      const accents = { ...selection.accents }
                      delete accents[key]
                      onChange({ ...selection, accents })
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {kinds.map((kind) => (
                    <div key={kind} className="flex items-center gap-2 rounded-md border px-3 py-2">
                      <span className="text-sm">{audioKindLabels[kind]}</span>
                      <Switch
                        aria-label={audioKindLabels[kind]}
                        disabled={disabled}
                        checked={Boolean(chosen[kind])}
                        onCheckedChange={(value) =>
                          onChange({
                            ...selection,
                            accents: { ...selection.accents, [key]: { ...chosen, [kind]: value } },
                          })
                        }
                      />
                    </div>
                  ))}
                </div>
              </fieldset>
            )
          })}
          {addable.length ? (
            <Select
              value={null}
              disabled={disabled}
              items={addable.map(({ key, title }) => ({ value: key, label: title }))}
              onValueChange={(value) => {
                const accent = addable.find(({ key }) => key === value)?.key
                if (accent)
                  onChange({
                    ...selection,
                    accents: { ...selection.accents, [accent]: { ...defaultAudioKinds[accent] } },
                  })
              }}
            >
              <SelectTrigger aria-label="添加口音">
                <SelectValue placeholder="+ 添加口音" />
              </SelectTrigger>
              <SelectContent>
                {addable.map(({ key, title }) => (
                  <SelectItem key={key} value={key}>
                    {title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  )
}
