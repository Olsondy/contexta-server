#!/usr/bin/env node
// Commit messages are English, start with a conventional type and carry no AI attribution, and
// commits are authored by people. Used by the commit-msg hook (file argument) and by CI on pull
// requests (`--range <base>..<head>`), since hooks can be skipped.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const CJK = /\p{Script=Han}/gu
const QUOTED = /`[^`]*`|"[^"]*"|“[^”]*”|「[^」]*」/g

// English prose may name a Chinese UI label ("the card on 我的"); a line counts as
// non-English when, outside quotes, it has more CJK characters than Latin letters.
function isNonEnglish(line) {
  const prose = line.replace(QUOTED, '')
  const cjk = prose.match(CJK)?.length ?? 0
  const latin = prose.match(/[a-z]/gi)?.length ?? 0
  return cjk > 0 && cjk > latin
}

export function findNonEnglishLines(message) {
  return message
    .split('\n')
    .filter((line) => !line.startsWith('#'))
    .filter(isNonEnglish)
}

const TYPES = ['feat', 'fix', 'refactor', 'docs', 'test', 'chore', 'perf', 'ci']
const SUBJECT = new RegExp(`^(?:${TYPES.join('|')})(?:\\([\\w./-]+\\))?!?: \\S`)
// Subjects git writes itself, plus autosquash markers that are rewritten before merge.
const GIT_SUBJECT = /^(?:Merge |Revert "|(?:fixup|squash|amend)! )/
const AI_ATTRIBUTION = [
  /^\s*co-authored-by:.*\b(?:claude|anthropic|codex|openai|chatgpt|gemini|copilot|cursor)\b/i,
  /\bgenerated (?:with|by) .*(?:claude|codex|chatgpt|gemini|copilot|cursor)/i,
]

const AI_NAME = '(?:claude|codex|chatgpt|gemini|copilot|cursor)'
// Matches whole tool names and vendor or bot addresses, so a person called Claude still passes.
const AI_IDENTITY = [
  new RegExp(`^${AI_NAME}(?:[ -](?:code|agent|swe-agent))?(?:\\[bot\\])? <`, 'i'),
  /@(?:[\w-]+\.)*(?:anthropic|openai|cursor)\.com>$/i,
  new RegExp(`[<+]${AI_NAME}(?:\\[bot\\])?@users\\.noreply\\.github\\.com>$`, 'i'),
]

/** Takes `Name <email>` for each role; GitHub counts either one as a contribution. */
export function checkCommitIdentity(identities) {
  return Object.entries(identities)
    .filter(([, identity]) => AI_IDENTITY.some((pattern) => pattern.test(identity)))
    .map(
      ([role, identity]) =>
        `${role} must be a person, not an AI tool: ${identity}; set git user.name and user.email, then run \`git commit --amend --reset-author\` (or \`git rebase\` with it for older commits)`,
    )
}

export function checkCommitMessage(message) {
  const lines = message.split('\n').filter((line) => !line.startsWith('#'))
  const subject = lines.find((line) => line.trim()) ?? ''
  const problems = []

  if (!GIT_SUBJECT.test(subject) && !SUBJECT.test(subject))
    problems.push(
      `subject must start with \`<type>: \` where type is one of ${TYPES.join(', ')}: ${subject}`,
    )

  for (const line of lines.filter((line) => AI_ATTRIBUTION.some((pattern) => pattern.test(line))))
    problems.push(
      `remove the AI attribution line (human \`Co-authored-by\` trailers are fine): ${line.trim()}`,
    )

  for (const line of lines.filter(isNonEnglish))
    problems.push(
      `write the message in English; Chinese UI labels may be quoted inside English sentences: ${line}`,
    )

  return problems
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' })
}

/** `git var` appends a timestamp and time zone to the identity. */
function currentIdentity(variable) {
  return git('var', variable)
    .trim()
    .replace(/ \d+ [+-]\d+$/, '')
}

function report(label, problems) {
  console.error(`${label}: commit rejected`)
  for (const problem of problems) console.error(`  - ${problem}`)
}

function main() {
  const rangeIndex = process.argv.indexOf('--range')
  if (rangeIndex > 0) {
    const range = process.argv[rangeIndex + 1]
    const shas = git('rev-list', range).split('\n').filter(Boolean)
    let failed = false
    for (const sha of shas) {
      const [parents, author, committer, ...message] = git(
        'log',
        '-1',
        '--format=%P%n%an <%ae>%n%cn <%ce>%n%B',
        sha,
      ).split('\n')
      const problems = checkCommitIdentity({ author, committer })
      // Merge commits keep the message git or GitHub wrote.
      if (!parents.includes(' ')) problems.push(...checkCommitMessage(message.join('\n')))
      if (problems.length) {
        report(sha.slice(0, 7), problems)
        failed = true
      }
    }
    if (failed) process.exit(1)
    return
  }
  const problems = [
    ...checkCommitIdentity({
      author: currentIdentity('GIT_AUTHOR_IDENT'),
      committer: currentIdentity('GIT_COMMITTER_IDENT'),
    }),
    ...checkCommitMessage(readFileSync(process.argv[2], 'utf8')),
  ]
  if (problems.length) {
    report('Commit', problems)
    process.exit(1)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
