'use client'

import { ExternalLink, X } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getConversationArtifactBatchAction } from '@/app/dashboard/(protected)/content-plans/actions'
import { audioKindLabels } from '@/components/agent/agent-proposal-audio-fields'
import { TaskStatusBadge } from '@/components/status-badges'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime } from '@/lib/format'
import { presentGenerationTaskStatus } from '@/modules/content/generation/operator-presentation'
import type { ConversationArtifactBatchDto } from '@/modules/content/generation/task-center-service'
import type { SchemeWorkbenchApprovedSchemeDto } from '@/modules/content/generation/workbench-service'
import { audioAccents } from '@/modules/system-parameters/registry'

const accentLabels = Object.fromEntries(audioAccents.map(({ key, label }) => [key, label]))

const desktopQuery = '(min-width: 1280px)'
function subscribeDesktop(onChange: () => void) {
  const media = window.matchMedia(desktopQuery)
  media.addEventListener('change', onChange)
  return () => media.removeEventListener('change', onChange)
}
function desktopSnapshot() {
  return window.matchMedia(desktopQuery).matches
}

export function ConversationArtifactPanel({
  scheme,
  title,
  open,
  onClose,
}: {
  scheme: SchemeWorkbenchApprovedSchemeDto | null
  title?: string
  open: boolean
  onClose: () => void
}) {
  const [batch, setBatch] = useState<ConversationArtifactBatchDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const schemeId = scheme?.id
  const desktop = useSyncExternalStore(subscribeDesktop, desktopSnapshot, () => true)

  useEffect(() => {
    if (!open || !schemeId) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    setBatch(null)
    setLoading(true)
    setError(false)
    async function refresh() {
      if (disposed || document.visibilityState === 'hidden') return
      try {
        const result = await getConversationArtifactBatchAction(schemeId ?? '')
        if (disposed) return
        if (result.error) setError(true)
        else {
          setBatch(result.batch ?? null)
          setError(false)
        }
      } catch {
        if (!disposed) setError(true)
      } finally {
        if (!disposed) {
          setLoading(false)
          timer = setTimeout(refresh, 5_000)
        }
      }
    }
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer)
        void refresh()
      } else clearTimeout(timer)
    }
    void refresh()
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [open, schemeId])

  if (!open) return null
  const rules = scheme?.configuration.contentSpec.rules
  const purposes = scheme?.configuration.contentSpec.purposes ?? []
  const content = (
    <>
      <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 px-4 py-2">
        <h2 className="text-sm font-medium">产物面板</h2>
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-lg"
                  render={
                    <Link
                      href={batch ? `/dashboard/tasks?batch=${batch.id}` : '/dashboard/tasks'}
                    />
                  }
                  aria-label="打开任务中心"
                />
              }
            >
              <ExternalLink aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="bottom">打开任务中心</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-lg"
                  aria-label="收起产物面板"
                  onClick={onClose}
                />
              }
            >
              <X aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent side="bottom">收起产物面板</TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!scheme ? (
          <p className="px-5 py-8 text-sm text-muted-foreground" role="status">
            当前会话没有已确认的方案。确认方案后，可在这里查看产物。
          </p>
        ) : (
          <div className="px-5 py-5">
            <p className="text-xs text-muted-foreground">已确认方案</p>
            <h2 className="mt-1 wrap-break-word text-base font-semibold">
              {title ?? scheme.title}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground tabular-nums">
              {formatDateTime(scheme.approvedAt)} 确认
            </p>
            <dl className="mt-5 grid grid-cols-2 gap-x-3 gap-y-4 text-sm">
              <div>
                <dt className="text-muted-foreground">阅读长度</dt>
                <dd className="mt-1">
                  {rules?.readingLength.minWords}–{rules?.readingLength.maxWords} 词
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">题目数量</dt>
                <dd className="mt-1">每词 {rules?.questionsPerItem} 题</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-muted-foreground">内容生成模型</dt>
                <dd className="mt-1 wrap-break-word">
                  {batch?.model || (loading ? '读取中…' : '暂无记录')}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="text-muted-foreground">音频</dt>
                <dd className="mt-1">
                  {!batch ? (
                    loading ? (
                      '读取中…'
                    ) : (
                      '暂无记录'
                    )
                  ) : batch.audio.length ? (
                    <ul className="space-y-1">
                      {batch.audio.map(({ accent, kinds }) => (
                        <li key={accent}>
                          {accentLabels[accent]} ·{' '}
                          {kinds.map((kind) => audioKindLabels[kind]).join('、')}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    '关闭'
                  )}
                </dd>
              </div>
            </dl>
            {purposes.map((purpose) => {
              const progress = batch?.purposes.find((item) => item.code === purpose.code)
              const purposeName = scheme?.currentNames.purposes[purpose.code] ?? purpose.name
              return (
                <section
                  key={purpose.code}
                  className="mt-5 border-t pt-4"
                  aria-label={`学习用途：${purposeName}`}
                >
                  <h3 className="wrap-break-word text-sm font-semibold">{purposeName}</h3>
                  {progress ? (
                    <p className="mt-1 text-sm text-muted-foreground">
                      {[
                        `已完成 ${progress.succeededCount}`,
                        progress.activeCount ? `生成中 ${progress.activeCount}` : null,
                        progress.unfinishedCount ? `未完成 ${progress.unfinishedCount}` : null,
                        progress.reusedCount ? `复用 ${progress.reusedCount}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      （共 {progress.memberCount} 个词）
                    </p>
                  ) : null}
                  <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-4 text-sm">
                    {purpose.theme ? (
                      <div>
                        <dt className="text-muted-foreground">内容主题</dt>
                        <dd className="mt-1 wrap-break-word">
                          {scheme?.currentNames.themes[purpose.theme.themeId] ?? purpose.theme.name}
                        </dd>
                      </div>
                    ) : null}
                    <div>
                      <dt className="text-muted-foreground">词条范围</dt>
                      <dd className="mt-1">
                        {purpose.targetScope.mode === 'explicit_words'
                          ? purpose.targetScope.words.length
                          : purpose.targetScope.requestedItemCount}{' '}
                        个词
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">难度</dt>
                      <dd className="mt-1">{purpose.difficulty}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-muted-foreground">用途说明</dt>
                      <dd className="mt-1 wrap-break-word">{purpose.guidance}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-muted-foreground">学习目标</dt>
                      <dd className="mt-1 wrap-break-word">{purpose.goal}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-muted-foreground">内容场景</dt>
                      <dd className="mt-1 wrap-break-word">{purpose.scenes.join('、')}</dd>
                    </div>
                  </dl>
                </section>
              )
            })}
            <section className="mt-5 border-t pt-4" aria-label="最终词条">
              <h3 className="text-sm font-semibold">全部词条</h3>
              <p lang="en" className="ctxa-type-word mt-2 wrap-break-word text-sm leading-6">
                {batch?.words.join('、') || (loading ? '读取中…' : '暂无记录')}
              </p>
            </section>
            <section className="mt-5 border-t pt-4" aria-label="对应的后台任务">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">后台任务</h3>
                {batch ? (
                  <TaskStatusBadge
                    status={batch.status}
                    label={presentGenerationTaskStatus(batch.status)}
                  />
                ) : null}
              </div>
              <p className="mt-2 font-mono text-xs text-muted-foreground" title={batch?.id}>
                {batch ? `批次 ${batch.id.slice(0, 8)}` : loading ? '读取中…' : '暂无批次记录'}
              </p>
            </section>
            {error ? (
              <p role="alert" className="mt-4 text-sm text-destructive">
                产物状态更新失败，正在重试。
              </p>
            ) : null}
          </div>
        )}
      </div>
    </>
  )
  return desktop ? (
    <aside
      id="conversation-artifact-panel"
      aria-label="产物面板"
      className="hidden min-h-0 min-w-0 flex-col border-l bg-background animate-in fade-in-0 motion-safe:slide-in-from-right-12 duration-(--duration-drawer) ease-(--ease-out) xl:flex"
    >
      {content}
    </aside>
  ) : (
    <Sheet
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose()
      }}
    >
      <SheetContent
        id="conversation-artifact-panel"
        side="right"
        showCloseButton={false}
        className="min-h-0 overflow-hidden w-full max-w-96 gap-0 p-0"
      >
        <SheetTitle className="sr-only">产物面板</SheetTitle>
        {content}
      </SheetContent>
    </Sheet>
  )
}
