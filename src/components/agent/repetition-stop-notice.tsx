'use client'

import { Pause, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AlertStatus } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  outputStopText,
  repetitionStopText,
} from '@/modules/content/generation/task-center-presentation'
import type { GenerationTaskBatchDto } from '@/modules/content/generation/task-center-service'

type RepetitionStops = GenerationTaskBatchDto['repetitionStops']
type OutputStops = GenerationTaskBatchDto['outputStops']

/** Batch header lines for checkpoint stops (ADR 0110, ADR 0122) and an operator pause. */
export function RepetitionStopStatus({
  stops,
  outputStops = [],
  pausedCount = 0,
}: {
  stops: RepetitionStops
  outputStops?: OutputStops
  pausedCount?: number
}) {
  if (stops.length === 0 && outputStops.length === 0 && pausedCount === 0) return null
  return (
    <div className="flex min-w-0 flex-col gap-1" data-slot="repetition-stop-status">
      {pausedCount > 0 && (
        <p role="status" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <AlertStatus tone="warning">已暂停</AlertStatus>
          <span className="min-w-0 text-muted-foreground tabular-nums">
            {pausedCount} 个排队任务已暂停
          </span>
        </p>
      )}
      {stops.map((stop) => (
        <p
          key={stop.batchPurposeId}
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm"
        >
          <AlertStatus tone="warning">题材重复</AlertStatus>
          <span className="min-w-0 text-muted-foreground wrap-anywhere">
            {repetitionStopText(stop, stops.length > 1)}
          </span>
        </p>
      ))}
      {outputStops.map((stop) => (
        <p
          key={`output:${stop.batchPurposeId}`}
          role="status"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm"
        >
          <AlertStatus tone="warning">输出异常</AlertStatus>
          <span className="min-w-0 text-muted-foreground tabular-nums wrap-anywhere">
            {outputStopText(stop, outputStops.length > 1)}
          </span>
        </p>
      ))}
    </div>
  )
}

function useDialogReport(open: boolean, onDialogChange?: (open: boolean) => void) {
  useEffect(() => {
    if (!open || !onDialogChange) return
    onDialogChange(true)
    return () => onDialogChange(false)
  }, [open, onDialogChange])
}

/** Whether the batch has stopped or paused runs waiting for someone to continue them. */
export function canContinueBatch(
  batch: Pick<GenerationTaskBatchDto, 'pausedCount' | 'repetitionStops' | 'outputStops'>,
) {
  return batch.pausedCount > 0 || batch.repetitionStops.length > 0 || batch.outputStops.length > 0
}

/**
 * Pause while runs are queued, continue once some are stopped or paused. Both confirm first and
 * are never optimistic; the batch row and the batch sheet header share them.
 */
export function BatchRunControls({
  batch,
  busy,
  size = 'sm',
  prominent = false,
  onPause,
  onContinue,
  onDialogChange,
}: {
  batch: Pick<
    GenerationTaskBatchDto,
    'schemeName' | 'counts' | 'pausedCount' | 'repetitionStops' | 'outputStops'
  >
  busy: boolean
  /** Rows use the compact size; the drawer toolbar matches its neighbours. */
  size?: 'sm' | 'default'
  /** Continue is the next step here, so it takes the primary color. */
  prominent?: boolean
  onPause: () => void
  onContinue: () => void
  onDialogChange?: (open: boolean) => void
}) {
  return (
    <>
      <PauseBatchButton
        batchName={batch.schemeName}
        queued={batch.counts.queued}
        busy={busy}
        size={size}
        onPause={onPause}
        onDialogChange={onDialogChange}
      />
      <ContinueRepetitionButton
        batchName={batch.schemeName}
        stops={batch.repetitionStops}
        outputStops={batch.outputStops}
        pausedCount={batch.pausedCount}
        busy={busy}
        size={size}
        prominent={prominent}
        onContinue={onContinue}
        onDialogChange={onDialogChange}
      />
    </>
  )
}

/** Stops the batch's queued runs after confirmation; running runs finish. Never optimistic. */
function PauseBatchButton({
  batchName,
  queued,
  busy,
  size,
  onPause,
  onDialogChange,
}: {
  batchName: string
  queued: number
  busy: boolean
  size: 'sm' | 'default'
  onPause: () => void
  onDialogChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  useDialogReport(open, onDialogChange)
  if (queued === 0) return null
  return (
    <>
      <Button
        variant="outline"
        size={size}
        disabled={busy}
        aria-label={`暂停 ${batchName}`}
        onClick={() => setOpen(true)}
      >
        <Pause data-icon="inline-start" />
        暂停
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>暂停 {queued} 个排队任务？</AlertDialogTitle>
            <AlertDialogDescription>
              执行中的任务会继续完成；暂停的任务之后可以继续生成。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setOpen(false)
                onPause()
              }}
            >
              暂停
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

/** Requeues every stopped or paused run of the batch after confirmation; never optimistic. */
function ContinueRepetitionButton({
  batchName,
  stops,
  outputStops,
  pausedCount,
  busy,
  size,
  prominent,
  onContinue,
  onDialogChange,
}: {
  batchName: string
  stops: RepetitionStops
  outputStops: OutputStops
  pausedCount: number
  busy: boolean
  size: 'sm' | 'default'
  prominent: boolean
  onContinue: () => void
  onDialogChange?: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  useDialogReport(open, onDialogChange)
  const groups = [...stops, ...outputStops]
  if (groups.length === 0 && pausedCount === 0) return null
  const count = groups.reduce((sum, stop) => sum + stop.stoppedCount, pausedCount)
  return (
    <>
      <Button
        variant={prominent ? 'default' : 'outline'}
        size={size}
        disabled={busy}
        aria-label={`继续生成 ${batchName}`}
        onClick={() => setOpen(true)}
      >
        <Play data-icon="inline-start" />
        继续生成
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>继续生成 {count} 个任务？</AlertDialogTitle>
            <AlertDialogDescription>
              {stops.length > 0
                ? '这些词按原方案和模型重新排队；题材重复停止的用途之后不再自动停止。'
                : '这些词按原方案和模型重新排队。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {groups.length > 1 && (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {groups.map((stop) => (
                <li key={`${'signal' in stop ? 'repetition' : 'output'}:${stop.batchPurposeId}`}>
                  {stop.purposeName} · {stop.themeName}：{stop.stoppedCount} 个
                </li>
              ))}
            </ul>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setOpen(false)
                onContinue()
              }}
            >
              继续生成
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
