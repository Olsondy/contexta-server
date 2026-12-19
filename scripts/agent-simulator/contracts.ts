import { z } from 'zod'
import { generationSchemeApprovalInputSchema } from '@/modules/content/generation/scheme-approval-contracts'
import { MAX_LEMMA_LENGTH, normalizeLemma } from '@/modules/content/word-rules'

const empty = z.strictObject({})
const conversation = z.strictObject({ conversationId: z.uuid() })

export const commandSchemas = {
  models: empty,
  sources: empty,
  start: empty,
  source: z.strictObject({
    name: z.string().trim().min(1),
    kind: z.enum(['manual', 'licensed', 'public_domain']),
    licenseNote: z.string().trim().min(1),
    referenceUrl: z.string().optional(),
  }),
  words: z.strictObject({
    lemmas: z.array(z.string().trim().min(1)).min(1).max(500),
  }),
  turn: conversation.extend({
    messageId: z.uuid(),
    modelVersionId: z.uuid(),
    text: z.string().trim().min(1).max(40_000),
    wordsFile: z.string().trim().min(1).optional(),
  }),
  answer: conversation.extend({
    questionSetId: z.uuid(),
    idempotencyKey: z.string().trim().min(1).max(160),
    answers: z.record(z.string().trim().min(1).max(240), z.string().trim().min(1).max(2_000)),
  }),
  conversation,
  approve: generationSchemeApprovalInputSchema,
  batch: z.strictObject({ batchId: z.uuid() }),
  process: z.strictObject({ batchId: z.uuid(), runIds: z.array(z.uuid()).min(1).optional() }),
  retry: z.strictObject({
    sourceRunId: z.uuid(),
    idempotencyKey: z.string().trim().min(1).max(160),
    modelVersionId: z.uuid().optional(),
  }),
  cancel: z.strictObject({ runId: z.uuid() }),
  regenerate: z.strictObject({
    sourceRunIds: z
      .array(z.uuid())
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length, 'Run 不能重复'),
    note: z.string().trim().min(1).max(500),
    idempotencyKey: z.uuid(),
    modelVersionId: z.uuid().optional(),
  }),
  content: z.strictObject({ revisionId: z.uuid() }),
} as const

export type CommandName = keyof typeof commandSchemas
export type Command = {
  [K in CommandName]: { name: K; input: z.infer<(typeof commandSchemas)[K]> }
}[CommandName]

export class SimulatorError extends Error {}

const MAX_TURN_WORDS = 500
const MAX_TURN_TEXT_LENGTH = 40_000

/**
 * Appends an operator-provided word list (one lemma per line; anything after a tab is ignored) to
 * the turn message. The Agent still resolves, confirms and proposes the words like typed ones.
 */
export function appendWordList(text: string, fileContent: string): string {
  const lemmas = new Map<string, string>()
  for (const line of fileContent.split(/\r?\n/)) {
    const lemma = (line.split('\t')[0] ?? '').trim().replace(/\s+/g, ' ')
    if (!lemma || lemma.startsWith('#')) continue
    if (lemma.includes(','))
      throw new SimulatorError(`词表中的“${lemma.slice(0, 40)}”含有逗号，每行只能有一个单词。`)
    if (lemma.length > MAX_LEMMA_LENGTH) {
      throw new SimulatorError(`词表中的“${lemma.slice(0, 40)}…”超过 ${MAX_LEMMA_LENGTH} 个字符。`)
    }
    const normalized = normalizeLemma(lemma)
    if (!lemmas.has(normalized)) lemmas.set(normalized, lemma)
  }
  if (lemmas.size === 0) throw new SimulatorError('词表文件没有可用的单词。')
  if (lemmas.size > MAX_TURN_WORDS) {
    throw new SimulatorError(
      `词表去重后有 ${lemmas.size} 个单词，单个用途最多 ${MAX_TURN_WORDS} 个；请拆成多个文件分次生成。`,
    )
  }
  const combined = `${text}\n\n指定单词（共 ${lemmas.size} 个，由运营提供；请按此顺序全部使用，不增删、不替换）：\n${[...lemmas.values()].join(', ')}`
  if (combined.length > MAX_TURN_TEXT_LENGTH) {
    throw new SimulatorError(`消息与词表合计超过 ${MAX_TURN_TEXT_LENGTH} 个字符。`)
  }
  return combined
}

export function parseCommand(name: string, input: unknown): Command {
  if (!Object.hasOwn(commandSchemas, name)) {
    throw new SimulatorError(`未知命令 ${name}；运行 pnpm agent:simulate --help 查看用法。`)
  }
  const commandName = name as CommandName
  const parsed = commandSchemas[commandName].safeParse(input)
  if (!parsed.success) {
    throw new SimulatorError(
      `输入格式不正确：${parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ')}`,
    )
  }
  // The selected schema validates the corresponding member of this command union.
  return { name: commandName, input: parsed.data } as Command
}

/** Explicit retries are opt-in; never expand a batch command to unrelated queue work. */
export function selectBatchRuns<T extends { runId: string }>(
  batch: { runs: T[]; retries: T[] },
  runIds?: string[],
): T[] {
  if (!runIds) return batch.runs
  if (new Set(runIds).size !== runIds.length) throw new SimulatorError('runIds 不能重复。')
  const available = new Map([...batch.runs, ...batch.retries].map((run) => [run.runId, run]))
  return runIds.map((id) => {
    const run = available.get(id)
    if (!run) throw new SimulatorError(`Run ${id} 不属于指定批次及其重试。`)
    return run
  })
}
