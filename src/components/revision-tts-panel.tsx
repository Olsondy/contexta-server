'use client'

import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { RevisionAudioControl } from '@/components/revision-audio-control'
import { RevisionTtsGenerationButton } from '@/components/revision-tts-generation-button'
import { SheetActions, SheetBody } from '@/components/sheet-layout'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type {
  ActiveTtsExecutionPreview,
  RevisionAudioItem,
  RevisionTtsState,
} from '@/modules/content/tts/contracts'

const statusLabels = {
  missing: '缺失',
  stale: '文本已变化',
  pending: '等待生成',
  running: '生成中',
  succeeded: '可试听',
  failed: '生成失败',
  unavailable: '文件不可用',
} as const

const jobStatusLabels = {
  pending: '等待生成',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
} as const

function statusTone(status: RevisionAudioItem['status']) {
  if (status === 'succeeded') return 'success'
  if (status === 'failed' || status === 'unavailable') return 'destructive'
  if (status === 'missing' || status === 'stale') return 'warning'
  if (status === 'running') return 'accent'
  return 'neutral'
}

const accents = (items: RevisionAudioItem[]) => [...new Set(items.map((item) => item.accent))]

const isActive = (item: RevisionAudioItem) => item.status === 'pending' || item.status === 'running'

export function RevisionTtsPanel({
  wordId,
  revisionId,
  state,
  canGenerate,
  execution,
}: {
  wordId: string
  revisionId: string
  state: RevisionTtsState
  canGenerate: boolean
  execution: ActiveTtsExecutionPreview
}) {
  const [selectedSlots, setSelectedSlots] = useState<string[]>([])
  const succeededCount = state.items.filter((item) => item.status === 'succeeded').length
  const pending = state.items.some(isActive)
  const complete = state.items.length > 0 && succeededCount === state.items.length
  const needsReplacement = state.items.some((item) => item.status === 'unavailable')
  const progressTone = complete
    ? 'success'
    : state.items.some((item) => item.status === 'failed' || item.status === 'unavailable')
      ? 'warning'
      : state.items.some((item) => item.status === 'missing' || item.status === 'stale')
        ? 'warning'
        : state.items.some((item) => item.status === 'running')
          ? 'accent'
          : 'neutral'
  const canOperate = state.configured && canGenerate && state.items.length > 0
  // A running job owns only its own slots until it settles; every other slot stays operable.
  const operable = state.items.filter((item) => !isActive(item))
  // Keys can outlive their rows across a refresh; act only on those still listed and operable.
  const selected = operable.filter((item) => selectedSlots.includes(item.slotInstanceKey))
  const allSelected = selected.length > 0 && selected.length === operable.length
  const unfinished = operable.filter((item) => item.status !== 'succeeded')
  const showFill = !complete && !needsReplacement && unfinished.length > 0
  // "Replace all" would leave out the slots still being generated, so it waits for them.
  const showReplaceAll = selected.length === 0 && !pending
  const selectedReplaceAudio = selected.some((item) => item.audioAssetId)
  const generation = { wordId, revisionId, execution }
  const activeSlots = state.items
    .filter(isActive)
    .map((item) => item.slotInstanceKey)
    .join('\n')

  // A slot that a job has started has been handled; it must not come back selected after the job.
  useEffect(() => {
    if (!activeSlots) return
    const active = new Set(activeSlots.split('\n'))
    setSelectedSlots((current) =>
      current.some((slot) => active.has(slot))
        ? current.filter((slot) => !active.has(slot))
        : current,
    )
  }, [activeSlots])

  if (!state.configured) {
    return (
      <SheetBody>
        <p className="text-sm text-muted-foreground">当前版本未配置音频。</p>
      </SheetBody>
    )
  }

  return (
    <>
      <SheetBody id="revision-audio" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="text-sm text-muted-foreground">
            {state.latestJob
              ? `最近任务 ${state.latestJob.id.slice(0, 8)} · ${jobStatusLabels[state.latestJob.status]}`
              : '尚未创建音频任务'}
          </p>
          <Badge variant="status">
            <BadgeDot tone={progressTone} active={pending && progressTone !== 'warning'} />
            <BadgeLabel>
              {succeededCount}/{state.items.length} 已完成
            </BadgeLabel>
          </Badge>
        </div>
        {state.latestJob?.providerCode.includes('fake') ? (
          <p className="text-sm text-muted-foreground">模拟音频 · 非真实语音</p>
        ) : null}
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                {canOperate ? (
                  <TableHead className="w-10">
                    <Checkbox
                      aria-label="选择全部音频"
                      checked={allSelected}
                      indeterminate={selected.length > 0 && !allSelected}
                      disabled={operable.length === 0}
                      onCheckedChange={(checked) =>
                        setSelectedSlots(
                          checked ? operable.map((item) => item.slotInstanceKey) : [],
                        )
                      }
                    />
                  </TableHead>
                ) : null}
                <TableHead>音频</TableHead>
                <TableHead>状态</TableHead>
                {canOperate ? <TableHead className="text-right">操作</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {state.items.map((item) => {
                const active = isActive(item)
                const isSelected = !active && selectedSlots.includes(item.slotInstanceKey)
                return (
                  <TableRow key={item.slotInstanceKey} data-state={isSelected ? 'selected' : null}>
                    {canOperate ? (
                      <TableCell>
                        <Checkbox
                          aria-label={`选择${item.label}`}
                          checked={isSelected}
                          disabled={active}
                          onCheckedChange={(checked) =>
                            setSelectedSlots((current) =>
                              checked
                                ? [...current, item.slotInstanceKey]
                                : current.filter((slot) => slot !== item.slotInstanceKey),
                            )
                          }
                        />
                      </TableCell>
                    ) : null}
                    <TableCell className="whitespace-normal wrap-anywhere">
                      <p className="font-medium">{item.label}</p>
                      {item.error ? (
                        <p className="mt-1 text-xs text-destructive">{item.error}</p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {/* A playable slot shows its player instead of a status badge. */}
                      {item.status === 'succeeded' && item.playbackPath ? (
                        <RevisionAudioControl
                          key={`${revisionId}:${item.slotInstanceKey}:${item.audioAssetId}`}
                          item={item}
                        />
                      ) : (
                        <Badge variant="status">
                          <BadgeDot
                            tone={statusTone(item.status)}
                            active={item.status === 'running' || item.status === 'pending'}
                          />
                          <BadgeLabel>{statusLabels[item.status]}</BadgeLabel>
                        </Badge>
                      )}
                    </TableCell>
                    {canOperate ? (
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          <RevisionTtsGenerationButton
                            {...generation}
                            key={`${revisionId}:${item.slotInstanceKey}`}
                            scope={{
                              kind: 'slots',
                              slotInstanceKeys: [item.slotInstanceKey],
                              label: item.audioAssetId ? '替换' : '生成',
                              replacesAudio: Boolean(item.audioAssetId),
                            }}
                            requiredAccents={[item.accent]}
                            triggerSize="sm"
                            // Only this slot waits for its job; the other rows stay available.
                            disabled={active}
                          />
                        </div>
                      </TableCell>
                    ) : null}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      </SheetBody>
      {canOperate && (selected.length > 0 || showFill || showReplaceAll) ? (
        <SheetActions>
          {selected.length > 0 ? (
            <fieldset aria-label="批量操作" className="mr-auto flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground" role="status">
                已选 {selected.length} 条音频
              </span>
              <Button variant="ghost" onClick={() => setSelectedSlots([])}>
                <X aria-hidden="true" data-icon="inline-start" />
                清空选择
              </Button>
            </fieldset>
          ) : null}
          {showFill ? (
            <RevisionTtsGenerationButton
              {...generation}
              key={`${revisionId}:fill`}
              scope={{ kind: 'fill_missing' }}
              requiredAccents={accents(unfinished)}
            />
          ) : null}
          {/* One replace action: the selected slots while rows are chosen, otherwise every slot. */}
          {selected.length > 0 ? (
            <RevisionTtsGenerationButton
              {...generation}
              // The dialog's choices belong to one selection; a new selection starts clean.
              key={`${revisionId}:selected:${selected.map((item) => item.slotInstanceKey).join('|')}`}
              scope={{
                kind: 'slots',
                slotInstanceKeys: selected.map((item) => item.slotInstanceKey),
                label: `${selectedReplaceAudio ? '替换' : '生成'}音频（${selected.length}）`,
                replacesAudio: selectedReplaceAudio,
              }}
              requiredAccents={accents(selected)}
            />
          ) : showReplaceAll ? (
            <RevisionTtsGenerationButton
              {...generation}
              key={`${revisionId}:all`}
              scope={{ kind: 'replace_all', needsReplacement }}
              requiredAccents={accents(state.items)}
            />
          ) : null}
        </SheetActions>
      ) : null}
    </>
  )
}
