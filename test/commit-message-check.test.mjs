import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  checkCommitIdentity,
  checkCommitMessage,
  findNonEnglishLines,
} from '../scripts/git/check-commit-message.mjs'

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

describe('commit identity', () => {
  const person = 'Olsond <olsondy@users.noreply.github.com>'
  const problems = (author, committer = person) => checkCommitIdentity({ author, committer }).length

  it('rejects AI tools as author or committer', () => {
    assert.equal(problems('Claude <noreply@anthropic.com>', 'Claude <noreply@anthropic.com>'), 2)
    assert.equal(problems(person, 'Claude <noreply@anthropic.com>'), 1)
    assert.equal(problems('Someone <noreply@anthropic.com>'), 1)
    assert.equal(problems('claude[bot] <209825114+claude[bot]@users.noreply.github.com>'), 1)
    assert.equal(problems('copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>'), 1)
    assert.equal(problems('Codex <codex@example.com>'), 1)
  })

  it('accepts people, GitHub merges and dependency bots', () => {
    assert.equal(problems(person, 'GitHub <noreply@github.com>'), 0)
    assert.equal(problems('Claude Monet <claude.monet@example.com>'), 0)
    assert.equal(problems('dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>'), 0)
  })
})
