import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkCommitMessage, findNonEnglishLines } from '../scripts/git/check-commit-message.mjs'

const ok = (message) => assert.deepEqual(checkCommitMessage(message), [])
const rejected = (message) => assert.equal(checkCommitMessage(message).length, 1)

describe('commit message language', () => {
  it('flags Chinese prose but allows Chinese UI labels inside English sentences', () => {
    assert.deepEqual(findNonEnglishLines('fix: 修复发布\n\nbody'), ['fix: 修复发布'])
    assert.deepEqual(findNonEnglishLines('fix: release\n\n发布按钮失效'), ['发布按钮失效'])
    assert.deepEqual(findNonEnglishLines('style: make 属实 the primary report disposition'), [])
    assert.deepEqual(findNonEnglishLines('feat: rename the tab to `词本`'), [])
    assert.deepEqual(findNonEnglishLines('fix: release\n# 请输入提交说明'), [])
  })
})

describe('commit message format', () => {
  it('requires a conventional type', () => {
    ok('feat: add launch prices')
    ok('docs(adr)!: reach client-only models through a CLI bridge')
    rejected('Allow choosing the content model when approving a scheme')
    rejected('design(tasks): update the retry workspace prototype')
  })

  it('accepts subjects git writes itself', () => {
    ok('Merge pull request #353 from Olsondy/feat/scheme-content-model-choice')
    ok('Revert "fix: default new tier names without a price"')
    ok('fixup! fix: default new tier names without a price')
  })

  it('rejects AI attribution but keeps human co-authors', () => {
    rejected('fix: x\n\nCo-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>')
    rejected('fix: x\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)')
    rejected('fix: x\n\nCo-authored-by: Codex <codex@openai.com>')
    ok('fix: x\n\nCo-authored-by: Olsondy <olsondy@users.noreply.github.com>')
  })
})
