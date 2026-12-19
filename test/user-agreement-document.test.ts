import { describe, expect, it } from 'vitest'
import {
  currentUserAgreementVersion,
  loadCurrentUserAgreement,
  parseUserAgreementDocument,
} from '@/modules/user-agreements/document'

const valid = `# 用户服务协议

前言第一段。

前言第二段，
跨行续写。

## 一、服务内容

第一条。

## 二、账户

第二条。
`

describe('User Agreement document (ADR 0102)', () => {
  it('parses the title, preamble and sections of the allowed subset', () => {
    expect(parseUserAgreementDocument('2026-11-27', valid)).toEqual({
      version: '2026-11-27',
      effectiveDate: '2026-11-27',
      title: '用户服务协议',
      preamble: ['前言第一段。', '前言第二段，跨行续写。'],
      sections: [
        { title: '一、服务内容', paragraphs: ['第一条。'] },
        { title: '二、账户', paragraphs: ['第二条。'] },
      ],
    })
  })

  it('derives the effective date from same-day revision versions', () => {
    expect(parseUserAgreementDocument('2026-11-27-2', valid).effectiveDate).toBe('2026-11-27')
  })

  it.each([
    ['a malformed version', 'v1', valid],
    ['a missing title', '2026-11-27', '## 一、服务内容\n\n第一条。'],
    ['a second title', '2026-11-27', `${valid}\n# 另一个标题\n`],
    ['no sections', '2026-11-27', '# 用户服务协议\n\n只有前言。'],
    ['an empty section', '2026-11-27', `${valid}\n## 三、空章节\n`],
    ['a list', '2026-11-27', `${valid}\n- 列表项\n`],
    ['a numbered list', '2026-11-27', `${valid}\n1. 列表项\n`],
    ['a deeper heading', '2026-11-27', `${valid}\n### 小节\n\n正文。\n`],
    ['a quote', '2026-11-27', `${valid}\n> 引用\n`],
    ['a table', '2026-11-27', `${valid}\n| a | b |\n`],
    ['a link', '2026-11-27', `${valid}\n见[隐私](https://example.com)。\n`],
    ['emphasis', '2026-11-27', `${valid}\n这是**重点**。\n`],
    ['a code span', '2026-11-27', `${valid}\n使用 \`code\`。\n`],
    ['inline HTML', '2026-11-27', `${valid}\n<b>加粗</b>\n`],
  ])('rejects %s', (_case, version, markdown) => {
    expect(() => parseUserAgreementDocument(version, markdown)).toThrow(
      /User agreement document is invalid/,
    )
  })

  it('ships a valid file for the current version', () => {
    const agreement = loadCurrentUserAgreement()
    expect(agreement.version).toBe(currentUserAgreementVersion)
    expect(agreement.title).toBe('用户服务协议')
    expect(agreement.sections.length).toBeGreaterThan(0)
  })
})
