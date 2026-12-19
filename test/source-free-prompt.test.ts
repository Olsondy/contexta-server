import { describe, expect, it } from 'vitest'
import {
  LEGACY_RULE_2,
  LEGACY_SOURCES_LINE,
  removeSourceFromFrozenTaskTemplate,
  SOURCE_FREE_RULE_2,
} from '@/modules/content/generation/source-free-prompt'
import { ContentServiceError } from '@/modules/content/service-contracts'

describe('source-free frozen task transform', () => {
  it.each(['\n', '\r\n'])('makes exactly the two authorized edits with %j newlines', (newline) => {
    const before = [
      'prefix',
      LEGACY_RULE_2,
      'unchanged {{word}}',
      LEGACY_SOURCES_LINE,
      'suffix',
    ].join(newline)
    const after = ['prefix', SOURCE_FREE_RULE_2, 'unchanged {{word}}', 'suffix'].join(newline)
    expect(removeSourceFromFrozenTaskTemplate(before)).toBe(after)
  })

  it('gives the same answer on repeated calls', () => {
    const template = `${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}`
    expect(removeSourceFromFrozenTaskTemplate(template)).toBe(
      removeSourceFromFrozenTaskTemplate(template),
    )
  })

  it('leaves an already source-free template unchanged', () => {
    const template = '  Custom template\r\n{{word}}\n'
    expect(removeSourceFromFrozenTaskTemplate(template)).toBe(template)
  })

  it('removes a source line at the end of the template', () => {
    expect(removeSourceFromFrozenTaskTemplate(`${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}`)).toBe(
      `${SOURCE_FREE_RULE_2}\n`,
    )
  })

  it.each([
    `${LEGACY_RULE_2.replace('当前词条', '基础词条')}\n${LEGACY_SOURCES_LINE}`,
    `${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}\n${LEGACY_SOURCES_LINE}`,
    `${LEGACY_RULE_2}\n${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}`,
    `${LEGACY_RULE_2}\n来源：{{sources}}`,
    `${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}\nextra {{sources}}`,
    // Review cycle 1: the renderer accepts spaced placeholders, and the rule alone still names
    // the source input; both must be refused rather than passed through.
    `${LEGACY_RULE_2}\n合法来源：{{ sources }}`,
    `${LEGACY_RULE_2}\n${LEGACY_SOURCES_LINE}\nextra {{ sources }}`,
    `custom\n{{ sources }}`,
    `${LEGACY_RULE_2}\n{{word}}`,
  ])('rejects an unrecognized legacy template', (template) => {
    expect(() => removeSourceFromFrozenTaskTemplate(template)).toThrow(ContentServiceError)
    expect(() => removeSourceFromFrozenTaskTemplate(template)).toThrow(
      expect.objectContaining({
        code: 'INVALID_STATE',
        message: '该任务冻结的 Prompt 无法自动去除来源，请通过新方案重新生成',
      }),
    )
  })
})
