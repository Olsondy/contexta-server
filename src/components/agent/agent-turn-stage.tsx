import { AlertCircle, CircleStop } from 'lucide-react'
import type { AgentTurnStage as AgentTurnStageValue } from '@/modules/content/generation/agent-turn-presentation'

const composingLabels = {
  text: '正在组织回复',
  query_result: '正在组织查询结果',
  word_recommendation: '正在整理词条建议',
  clarification: '正在准备补充问题',
  scheme: '正在整理方案',
} as const

export function AgentTurnStage({
  stage,
  live = false,
}: {
  stage: AgentTurnStageValue
  live?: boolean
}) {
  // The animated assistant avatar is the busy indicator, so the label sits in the signature row.
  if (stage.phase === 'understanding' || stage.phase === 'composing') {
    return (
      <span
        className="shrink-0"
        aria-live={live ? 'polite' : undefined}
        aria-atomic={live ? true : undefined}
      >
        {stage.phase === 'understanding' ? '正在理解你的需求' : composingLabels[stage.artifactKind]}
      </span>
    )
  }

  if (stage.phase === 'acting') return null

  if (stage.phase === 'failed' || stage.phase === 'interrupted') {
    const failed = stage.phase === 'failed'
    const Icon = failed ? AlertCircle : CircleStop
    return (
      <div
        className="flex max-w-180 items-start gap-2.5"
        aria-live={live ? 'assertive' : undefined}
        aria-atomic={live ? true : undefined}
      >
        <span
          className={
            failed
              ? 'mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center text-destructive'
              : 'mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center text-muted-foreground'
          }
        >
          <Icon className="size-3" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <strong className="block text-sm font-semibold text-foreground">
            {failed ? '本轮处理失败' : '本轮已停止'}
          </strong>
          <p className="mt-1 wrap-break-word text-sm leading-6 text-muted-foreground">
            {failed
              ? '本轮没有完成，可检查提示后重新发送。'
              : '停止前已返回的公开内容和处理记录会继续保留。'}
          </p>
        </div>
      </div>
    )
  }

  return null
}
