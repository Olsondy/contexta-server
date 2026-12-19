import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { appendWordList, parseCommand, selectBatchRuns } from '../scripts/agent-simulator/contracts'

describe('agent simulator execution boundary', () => {
  it('requires an explicit batch instead of allowing global queue consumption', () => {
    expect(() => parseCommand('process', {})).toThrow('batchId')
    expect(() => parseCommand('process', { batchId: randomUUID(), runIds: [] })).toThrow()
  })

  it('does not silently include retries or accept another batch run', () => {
    const batch = { runs: [{ runId: randomUUID() }], retries: [{ runId: randomUUID() }] }
    expect(selectBatchRuns(batch)).toEqual(batch.runs)
    const retry = batch.retries[0]
    if (!retry) throw new Error('Missing retry')
    expect(selectBatchRuns(batch, [retry.runId])).toEqual([retry])
    expect(() => selectBatchRuns(batch, [retry.runId, randomUUID()])).toThrow('不属于')
    expect(() => selectBatchRuns(batch, [retry.runId, retry.runId])).toThrow('不能重复')
  })

  it('allows the Agent audio default or an explicit choice, without model overrides', () => {
    const approval = {
      proposalId: randomUUID(),
      expectedContentHash: 'a'.repeat(64),
      title: 'Academic reading',
      purposes: [
        {
          purposeCode: 'purpose-0123456789abcdef01234567',
          createPurpose: false,
          name: '学术阅读',
          titleEn: 'Academic Reading',
          selection: { mode: 'explicit_words', lemmas: ['analyze'] },
        },
      ],
      automaticTts: { enabled: false },
    }
    expect(parseCommand('approve', approval).name).toBe('approve')
    expect(() => parseCommand('approve', { ...approval, modelVersionId: randomUUID() })).toThrow()
    const inherited = parseCommand('approve', { ...approval, automaticTts: undefined })
    expect(inherited.input).not.toHaveProperty('automaticTts.enabled')
    expect(
      parseCommand('approve', { ...approval, automaticTts: { enabled: true } }).input,
    ).toMatchObject({ automaticTts: { enabled: true } })
    expect(() => parseCommand('approve', { ...approval, automaticTts: {} })).toThrow()
    expect(() => parseCommand('approve', { ...approval, title: 'x'.repeat(161) })).toThrow()
    expect(() =>
      parseCommand('approve', { ...approval, purposes: Array(9).fill(approval.purposes[0]) }),
    ).toThrow()
    expect(() =>
      parseCommand('approve', {
        ...approval,
        purposes: [{ ...approval.purposes[0], name: '   ' }],
      }),
    ).toThrow()
  })

  it('requires a caller-owned message identity and an explicit model', () => {
    const turn = {
      conversationId: randomUUID(),
      messageId: randomUUID(),
      modelVersionId: randomUUID(),
      text: '推荐三个词',
    }
    expect(parseCommand('turn', turn).name).toBe('turn')
    expect(() => parseCommand('turn', { ...turn, messageId: undefined })).toThrow()
    expect(() => parseCommand('turn', { ...turn, modelVersionId: undefined })).toThrow()
    expect(() => parseCommand('publish', {})).toThrow('未知命令')
  })

  it('requires distinct explicit runs, a note and a stable identity for regeneration', () => {
    const runId = randomUUID()
    const input = { sourceRunIds: [runId], note: '例句更口语化', idempotencyKey: randomUUID() }
    expect(parseCommand('regenerate', input).name).toBe('regenerate')
    expect(() => parseCommand('regenerate', { ...input, sourceRunIds: [runId, runId] })).toThrow()
    expect(() => parseCommand('regenerate', { ...input, note: ' ' })).toThrow()
    expect(() => parseCommand('regenerate', { ...input, idempotencyKey: undefined })).toThrow()
  })

  it('accepts an explicit retry model without adding one when omitted', () => {
    const retry = { sourceRunId: randomUUID(), idempotencyKey: randomUUID() }
    const modelVersionId = randomUUID()
    expect(parseCommand('retry', retry).input).not.toHaveProperty('modelVersionId')
    expect(parseCommand('retry', { ...retry, modelVersionId }).input).toMatchObject({
      modelVersionId,
    })
    expect(() => parseCommand('retry', { ...retry, modelVersionId: 'unknown' })).toThrow()
  })

  it('appends a word list file to the turn message without changing the words', () => {
    const text = appendWordList(
      '生成雅思词本',
      '# batch 1\nabandon\tv. 放弃\r\n\nAbandon\nwell-being\n  vice   versa \n',
    )
    expect(text).toBe(
      '生成雅思词本\n\n指定单词（共 3 个，由运营提供；请按此顺序全部使用，不增删、不替换）：\nabandon, well-being, vice versa',
    )
    expect(() => appendWordList('x', '\n# only a comment\n')).toThrow('没有可用')
    const tooMany = Array.from({ length: 501 }, (_, index) => `word${index}`).join('\n')
    expect(() => appendWordList('x', tooMany)).toThrow('最多 500')
    expect(() => appendWordList('x', 'a'.repeat(121))).toThrow('超过 120')
    expect(() => appendWordList('x', 'abandon, abide')).toThrow('逗号')
  })
})
