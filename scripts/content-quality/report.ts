import 'dotenv/config'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import postgres from 'postgres'
import { z } from 'zod'
import type {
  QualityAction,
  QualityGrade,
  QualityReport,
  QualityRequirements,
} from '@/modules/content/quality/contracts'
import { inspectContentQuality } from '@/modules/content/quality/inspect'
import {
  inspectRepetition,
  type RepetitionInput,
  repetitionInputOf,
} from '@/modules/content/quality/repetition'
import { qualityRequirementsFromRunSnapshot } from '@/modules/content/quality/requirements'
import { type QualityRuleId, qualityRuleCatalog } from '@/modules/content/quality/rule-catalog'

type Scope = 'current' | 'all'

type RevisionRow = {
  revisionId: string
  wordId: string
  lemma: string
  normalizedLemma: string
  status: string
  creationMethod: string
  contentStandardKey: string | null
  contentStandardVersion: string | null
  contentHash: string | null
  purposeName: string
  themeName: string
  batchId: string | null
  model: string | null
  contentRules: unknown
  senseHints: unknown
  repairCount: number
  modules: unknown[]
}

type ReportItem = Omit<RevisionRow, 'modules' | 'contentRules' | 'senseHints'> & {
  report: QualityReport
  url: string
  repetition: RepetitionInput
}

function repetitionRows(items: ReportItem[]): string[] {
  const groups = new Map<string, ReportItem[]>()
  for (const item of items) {
    const key = `${item.purposeName} / ${item.themeName}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([key, members]) => {
      const signal = inspectRepetition(members.map((member) => member.repetition))
      if (!signal) return []
      const nouns = signal.topProperNouns
        .map((noun) => `${noun.word} ${percent(noun.share, 1)}`)
        .join('、')
      return [
        `| ${key} | ${signal.revisions} | ${percent(signal.readingOpeningRepeatRate, 1)} | ${percent(signal.questionOpeningRepeatRate, 1)} | ${nouns || '-'} | ${signal.needsReview ? '需复核' : '-'} |`,
      ]
    })
}

const grades: QualityGrade[] = ['F', 'D', 'C', 'B', 'A']

/** Worst grade first; the internal score only orders items inside one grade and is never shown. */
function byRisk(left: ReportItem, right: ReportItem): number {
  const grade = grades.indexOf(left.report.grade) - grades.indexOf(right.report.grade)
  return grade !== 0 ? grade : (left.report.score ?? -1) - (right.report.score ?? -1)
}
const actionLabel: Record<QualityAction, string> = {
  must_fix: '必须修复',
  regenerate: '建议重新生成',
  regenerate_exercises: '重新生成（重点：练习）',
  local_edit: '局部编辑',
  item_review: '逐项校对',
  quick_review: '快速复核',
  sample_review: '抽样复核',
}

function requirementsOf(row: RevisionRow): QualityRequirements | null {
  return qualityRequirementsFromRunSnapshot(row.contentRules, row.senseHints)
}

async function loadRevisions(sql: postgres.TransactionSql, scope: Scope): Promise<RevisionRow[]> {
  return sql<RevisionRow[]>`
    with ranked as (
      select r.*, row_number() over (
        partition by r.word_id, r.purpose_id, r.theme_id order by r.revision_number desc
      ) as rank
      from word_revisions r
    )
    select
      r.id as "revisionId",
      r.word_id as "wordId",
      w.lemma,
      w.normalized_lemma as "normalizedLemma",
      r.status::text as status,
      r.creation_method as "creationMethod",
      r.content_standard_key as "contentStandardKey",
      r.content_standard_version as "contentStandardVersion",
      r.content_hash as "contentHash",
      lp.name as "purposeName",
      t.name as "themeName",
      gr.generation_batch_id as "batchId",
      gr.input_snapshot -> 'routingSnapshot' -> 'content' ->> 'model' as model,
      gr.input_snapshot -> 'scheme' -> 'contentRules' as "contentRules",
      gr.input_snapshot -> 'word' -> 'selectedSenseHints' as "senseHints",
      coalesce((
        select sum(s.repair_count)::int from generation_run_stages s
        where s.generation_run_id = gr.id
      ), 0) as "repairCount",
      coalesce((
        select json_agg(json_build_object(
          'moduleKey', m.module_key,
          'moduleType', m.module_type,
          'schemaVersion', m.schema_version,
          'position', m.position,
          'payload', m.payload,
          'contentHash', m.content_hash
        ) order by m.position)
        from revision_content_modules m where m.word_revision_id = r.id
      ), '[]'::json) as modules
    from ranked r
    join words w on w.id = r.word_id
    join learning_purposes lp on lp.id = r.purpose_id
    join content_themes t on t.id = r.theme_id
    left join generation_runs gr on gr.id = r.generation_run_id
    where ${scope} = 'all' or (r.rank = 1 and r.status in ('draft', 'in_review'))
    order by w.normalized_lemma, lp.name, t.name
  `
}

/** Deterministic PRNG so a sample can be reproduced from its recorded seed. */
function seededRandom(seed: string): () => number {
  let state = 0
  for (const char of seed) state = (Math.imul(31, state) + char.charCodeAt(0)) | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

function shuffled<T>(values: readonly T[], random: () => number): T[] {
  const copy = [...values]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1))
    ;[copy[index], copy[swap]] = [copy[swap] as T, copy[index] as T]
  }
  return copy
}

function stratumOf(item: ReportItem): string {
  return [item.batchId ?? 'manual', item.model ?? '-', item.purposeName, item.themeName].join(' | ')
}

function stratifiedSample(items: ReportItem[], rate: number, random: () => number): ReportItem[] {
  const strata = new Map<string, ReportItem[]>()
  for (const item of items)
    strata.set(stratumOf(item), [...(strata.get(stratumOf(item)) ?? []), item])
  return [...strata.keys()].sort().flatMap((key) => {
    const members = strata.get(key) ?? []
    return shuffled(members, random).slice(0, Math.max(1, Math.ceil(members.length * rate)))
  })
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\n]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text
}

function csv(rows: unknown[][]): string {
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\n')}\n`
}

function percent(part: number, total: number): string {
  return total === 0 ? '-' : `${((part / total) * 100).toFixed(0)}%`
}

function gradeCounts(items: ReportItem[]): Record<QualityGrade, number> {
  const counts = { F: 0, D: 0, C: 0, B: 0, A: 0 }
  for (const item of items) counts[item.report.grade] += 1
  return counts
}

function topFindings(item: ReportItem, limit = 3): string {
  return [...item.report.findings]
    .filter((finding) => finding.severity !== 'hint')
    .sort((left, right) => right.penalty - left.penalty)
    .slice(0, limit)
    .map((finding) => `${finding.ruleId}：${finding.messageZh}`)
    .join('；')
}

function itemLine(item: ReportItem): string {
  return `| [${item.lemma}](${item.url}) | ${item.purposeName} / ${item.themeName} | ${item.report.grade} | ${actionLabel[item.report.action]} | ${topFindings(item).replace(/\|/gu, '｜')} |`
}

function batchRows(items: ReportItem[], keyOf: (item: ReportItem) => string) {
  const groups = new Map<string, ReportItem[]>()
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item])
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, members]) => {
      const stats = members.flatMap((member) =>
        member.report.statistics ? [member.report.statistics] : [],
      )
      const singleChoice = stats.reduce((sum, stat) => sum + stat.singleChoiceCount, 0)
      const positions = [1, 2, 3, 4].map((position) =>
        percent(
          stats.reduce((sum, stat) => sum + (stat.answerPositionCounts[position] ?? 0), 0),
          singleChoice,
        ),
      )
      const longest = stats.reduce((sum, stat) => sum + stat.correctLongestCount, 0)
      const trueFalse = stats.reduce((sum, stat) => sum + stat.trueFalseCount, 0)
      const trueCount = stats.reduce((sum, stat) => sum + stat.trueCount, 0)
      const counts = gradeCounts(members)
      return `| ${key} | ${members.length} | ${grades.map((grade) => counts[grade]).join(' / ')} | ${positions.join(' / ')} | ${percent(longest, singleChoice)} | ${percent(trueCount, trueFalse)} |`
    })
}

function markdown(
  items: ReportItem[],
  meta: { generatedAt: string; scope: Scope; seed: string; sampleRate: number },
  sampleA: ReportItem[],
): string {
  const counts = gradeCounts(items)
  const actions = new Map<QualityAction, number>()
  for (const item of items)
    actions.set(item.report.action, (actions.get(item.report.action) ?? 0) + 1)

  const ruleHits = new Map<string, { findings: number; revisions: Set<string> }>()
  for (const item of items) {
    for (const finding of item.report.findings) {
      const entry = ruleHits.get(finding.ruleId) ?? { findings: 0, revisions: new Set<string>() }
      entry.findings += 1
      entry.revisions.add(item.revisionId)
      ruleHits.set(finding.ruleId, entry)
    }
  }
  const ruleLines = [...ruleHits.entries()]
    .sort(([, left], [, right]) => right.revisions.size - left.revisions.size)
    .map(([ruleId, entry]) => {
      const rule = qualityRuleCatalog[ruleId as QualityRuleId]
      return `| ${ruleId} | ${rule.titleZh} | ${rule.severity} / ${rule.kind} | ${entry.findings} | ${entry.revisions.size}（${percent(entry.revisions.size, items.length)}） |`
    })

  const worst = items
    .filter(
      (item) => item.report.grade === 'F' || item.report.grade === 'D' || item.report.grade === 'C',
    )
    .sort(byRisk)

  const itemTable = (rows: ReportItem[]) =>
    rows.length === 0
      ? '无。'
      : [
          '| 单词 | 用途 / 主题 | 等级 | 建议 | 主要问题 |',
          '| --- | --- | --- | --- | --- |',
          ...rows.map(itemLine),
        ].join('\n')

  return `# 内容质量只读报告

- 生成时间：${meta.generatedAt}
- 规则集：${items[0]?.report.rulesetVersion ?? '-'}
- 范围：${meta.scope === 'current' ? '每个单词／用途／主题的最新草稿或审核中版本' : '全部版本'}，共 ${items.length} 份
- 抽样种子：${meta.seed}；A 级抽样比例 ${meta.sampleRate * 100}%

本报告只读，不写数据库、不调用模型。等级用于分流和定位，不证明内容正确；扣分与阈值为待校准起点（ADR 0092）。

## 等级分布

| 等级 | F | D | C | B | A |
| --- | --- | --- | --- | --- | --- |
| 份数 | ${grades.map((grade) => counts[grade]).join(' | ')} |
| 占比 | ${grades.map((grade) => percent(counts[grade], items.length)).join(' | ')} |

| 建议动作 | 份数 |
| --- | --- |
${[...actions.entries()].map(([action, count]) => `| ${actionLabel[action]} | ${count} |`).join('\n')}

## 规则命中

| 规则 | 说明 | 严重度 / 类型 | 命中次数 | 涉及份数 |
| --- | --- | --- | --- | --- |
${ruleLines.join('\n')}

## 批次与模型信号

正确项位置分布期望约各 25%，正确项最长比例期望约 25%。

| 生成批次 | 份数 | F / D / C / B / A | 正确项位置 1 / 2 / 3 / 4 | 正确项最长 | 判断题为真 |
| --- | --- | --- | --- | --- | --- |
${batchRows(items, (item) => item.batchId?.slice(0, 8) ?? '人工／导入').join('\n')}

| 模型 | 份数 | F / D / C / B / A | 正确项位置 1 / 2 / 3 / 4 | 正确项最长 | 判断题为真 |
| --- | --- | --- | --- | --- | --- |
${batchRows(items, (item) => item.model ?? '人工／导入').join('\n')}

## 题材重复

同一用途与主题下逐词独立生成，单份都是 A 也可能整本在讲同一个故事。阅读开头取前 5 个词、题目语境取前 4 个词，统计与其他份相同的比例；高频专有名词按出现份数统计，常见于反复使用的人名。开头重复率达到 20% 或单个专有名词出现在 25% 以上的份数时标为需复核；不足 4 份的组合不统计。

| 用途 / 主题 | 份数 | 阅读开头重复 | 题目语境开头重复 | 高频专有名词 | 信号 |
| --- | --- | --- | --- | --- | --- |
${repetitionRows(items).join('\n')}

## A 级分层抽样（${meta.sampleRate * 100}%）

按生成批次、模型、用途、主题分层，每层至少 1 份，共 ${sampleA.length} 份；成员见 \`items.csv\` 的“抽样”列。

## 待处理（F / D / C 级，共 ${worst.length} 份）

${itemTable(worst)}
`
}

const { values } = parseArgs({
  options: {
    scope: { type: 'string', default: 'current' },
    out: { type: 'string' },
    seed: { type: 'string' },
    'sample-rate': { type: 'string', default: '0.1' },
    'base-url': { type: 'string', default: 'http://127.0.0.1:3100' },
    help: { type: 'boolean', default: false },
  },
})
if (values.help) {
  process.stderr.write(
    'Usage: pnpm content:quality-report [--scope current|all] [--out <dir>] [--seed <text>] [--sample-rate 0.1] [--base-url <url>]\n',
  )
  process.exit(0)
}
const scope = z.enum(['current', 'all']).parse(values.scope)
const sampleRate = z.coerce.number().gt(0).lte(1).parse(values['sample-rate'])
const generatedAt = new Date().toISOString()
const seed = values.seed ?? generatedAt
const outDir = resolve(
  values.out ?? `.local/content-quality/${generatedAt.replace(/[:.]/gu, '-').slice(0, 19)}`,
)
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required; run from a checkout with .env')

const sql = postgres(databaseUrl, { max: 1, prepare: false })
try {
  const rows = await sql.begin('read only', (tx) => loadRevisions(tx, scope))
  const items: ReportItem[] = rows.map(({ modules, contentRules, senseHints, ...row }) => ({
    ...row,
    repetition: repetitionInputOf(modules),
    url: `${values['base-url']}/dashboard/words/${row.wordId}?revision=${row.revisionId}`,
    report: inspectContentQuality({
      revisionId: row.revisionId,
      lemma: row.normalizedLemma,
      contentStandardKey: row.contentStandardKey,
      contentStandardVersion: row.contentStandardVersion,
      storedContentHash: row.contentHash,
      modules,
      requirements: requirementsOf({ ...row, modules, contentRules, senseHints }),
    }),
  }))

  const random = seededRandom(seed)
  const byRiskOrder = [...items].sort(byRisk)
  const gradeA = items.filter((item) => item.report.grade === 'A')
  const sampleA = stratifiedSample(gradeA, sampleRate, random)
  const sampled = new Set(sampleA.map((item) => item.revisionId))

  await mkdir(outDir, { recursive: true })
  await writeFile(
    resolve(outDir, 'report.json'),
    `${JSON.stringify({ schemaVersion: 'content-quality-report.v1', generatedAt, scope, seed, sampleRate, items: items.map(({ repetition: _repetition, ...item }) => item) }, null, 2)}\n`,
  )
  await writeFile(
    resolve(outDir, 'report.md'),
    markdown(items, { generatedAt, scope, seed, sampleRate }, sampleA),
  )
  await writeFile(
    resolve(outDir, 'items.csv'),
    csv([
      [
        '单词',
        '用途',
        '主题',
        '状态',
        '来源',
        '生成批次',
        '模型',
        'Repair 次数',
        '等级',
        '建议',
        'major',
        'minor',
        'hint',
        '主要问题',
        '抽样',
        '人工结论',
        '链接',
      ],
      ...byRiskOrder.map((item) => [
        item.lemma,
        item.purposeName,
        item.themeName,
        item.status,
        item.creationMethod,
        item.batchId,
        item.model,
        item.repairCount,
        item.report.grade,
        actionLabel[item.report.action],
        item.report.severityCounts.major,
        item.report.severityCounts.minor,
        item.report.severityCounts.hint,
        topFindings(item, 5),
        sampled.has(item.revisionId) ? '是' : '',
        '',
        item.url,
      ]),
    ]),
  )
  await writeFile(
    resolve(outDir, 'findings.csv'),
    csv([
      [
        '单词',
        '用途',
        '主题',
        '等级',
        '规则',
        '说明',
        '严重度',
        '类型',
        '扣分',
        '模块',
        '题目',
        '选项',
        '词义',
        '字段',
        '证据',
        '原因',
        '人工结论',
        '链接',
      ],
      ...byRiskOrder.flatMap((item) =>
        item.report.findings.map((finding) => [
          item.lemma,
          item.purposeName,
          item.themeName,
          item.report.grade,
          finding.ruleId,
          qualityRuleCatalog[finding.ruleId as QualityRuleId].titleZh,
          finding.severity,
          finding.kind,
          finding.penalty,
          finding.locator.moduleKey,
          finding.locator.questionKey,
          finding.locator.optionKey,
          finding.locator.senseKey,
          finding.locator.field,
          finding.evidence,
          finding.messageZh,
          '',
          item.url,
        ]),
      ),
    ]),
  )
  const counts = gradeCounts(items)
  process.stdout.write(
    `${items.length} revisions · ${grades.map((grade) => `${grade} ${counts[grade]}`).join(' · ')}\n${outDir}\n`,
  )
} finally {
  await sql.end()
}
