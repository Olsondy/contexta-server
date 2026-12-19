import { z } from 'zod'

export type AuditLogDomainSpec = {
  value: string
  label: string
  targetTypes?: readonly string[]
  targetTypePrefixes?: readonly string[]
  actionPrefixes?: readonly string[]
}

/**
 * Business areas over what existing writers record. The query predicate and the label shown
 * on a record both derive from this one list, so they cannot disagree.
 */
export const auditLogDomains = [
  {
    value: 'content',
    label: '词条与词本',
    targetTypes: [
      'word',
      'word_revision',
      'word_revision_batch',
      'wordbook',
      'wordbook_member',
      'content_source',
      'content_question_report',
    ],
  },
  { value: 'release', label: '词本发布', targetTypes: ['wordbook_release'] },
  {
    value: 'assistant',
    label: '内容助手',
    targetTypes: ['agent_message', 'agent_proposal'],
    targetTypePrefixes: ['agent_conversation'],
  },
  {
    value: 'generation_task',
    label: '生成任务',
    targetTypes: [
      'generation_batch',
      'generation_run',
      'generation_selection_snapshot',
      'approved_generation_scheme',
    ],
  },
  // Every model vendor configuration change is recorded under the `generation.` actions.
  { value: 'model_service', label: '模型厂商', actionPrefixes: ['generation.'] },
  {
    value: 'speech',
    label: '语音模型',
    targetTypes: ['audio_asset'],
    targetTypePrefixes: ['tts_'],
  },
  { value: 'agent_copy', label: '助手配置', targetTypes: ['agent_copy_scope'] },
  {
    value: 'rewards',
    label: '奖励与伙伴',
    targetTypes: [
      'reward_rule',
      'account_progression',
      'buddy',
      'appearance',
      'badgeDefinition',
      'goalPreset',
    ],
  },
  {
    value: 'learner',
    label: '学习者',
    targetTypes: ['client_audio_playback'],
    targetTypePrefixes: ['learner'],
  },
] as const satisfies readonly AuditLogDomainSpec[]

export type AuditLogDomain = (typeof auditLogDomains)[number]['value']

export function domainOfAuditRecord(record: {
  action: string
  targetType: string
}): AuditLogDomain | null {
  const spec = (auditLogDomains as readonly AuditLogDomainSpec[]).find(
    (domain) =>
      domain.actionPrefixes?.some((prefix) => record.action.startsWith(prefix)) ||
      domain.targetTypes?.includes(record.targetType) ||
      domain.targetTypePrefixes?.some((prefix) => record.targetType.startsWith(prefix)),
  )
  return (spec?.value as AuditLogDomain | undefined) ?? null
}

export const AUDIT_LOG_PAGE_SIZE = 50
/** The value of the operator filter that selects records written without an administrator. */
export const SYSTEM_AUDIT_ACTOR = 'system'

const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .optional()
    .transform((value) => value || undefined)

export const auditLogFilterSchema = z
  .strictObject({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    domain: z.enum(auditLogDomains.map((domain) => domain.value)).optional(),
    /** Matches the action code itself or any action below it, e.g. `generation.provider`. */
    action: optionalText(120, '动作代码过长'),
    targetType: optionalText(80, '对象类型过长'),
    /** One pasted identifier: the record, its target or its request. */
    id: optionalText(160, '这个 ID 超过 160 个字符，不像对象、请求或记录 ID'),
    /** An administrator ID, or `system` for records without one. */
    actor: optionalText(120, '操作人不正确'),
    page: z.coerce.number().int().min(1).default(1),
  })
  .refine((filter) => !filter.from || !filter.to || filter.from <= filter.to, {
    message: '开始日期不能晚于结束日期',
    path: ['from'],
  })

export type AuditLogFilter = z.input<typeof auditLogFilterSchema>
