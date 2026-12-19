import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { parse } from 'dotenv'
import postgres from 'postgres'
import { parseContentModule } from '@/modules/content/generation/content-modules/registry'
import type { FindingDraft } from '@/modules/content/quality/rule-catalog'
import { analysisRules } from '@/modules/content/quality/rules/analysis'
import { buildRuleContext, type QualityRuleContext } from '@/modules/content/quality/rules/context'

// Audit only: imports the two pure rule functions, never Services, Worker or report persistence.
const { values } = parseArgs({
  options: {
    'baseline-root': { type: 'string' },
    'env-file': { type: 'string' },
    out: { type: 'string', default: '.local/content-quality/answer-letter-v3-v4' },
  },
})
if (!values['baseline-root'] || !values['env-file']) {
  throw new Error('Required: --baseline-root <v3 repository> --env-file <database env file>')
}
const baselineRoot = resolve(values['baseline-root'])
const baselinePath = resolve(baselineRoot, 'src/modules/content/quality/rules/analysis.ts')
const candidatePath = resolve('src/modules/content/quality/rules/analysis.ts')
if (baselinePath === candidatePath) throw new Error('Baseline and candidate must be separate files')
const baselineContracts = await readFile(
  resolve(baselineRoot, 'src/modules/content/quality/contracts.ts'),
  'utf8',
)
if (!baselineContracts.includes("QUALITY_RULESET_VERSION = 'quality-ruleset.v3'")) {
  throw new Error('Baseline must declare quality-ruleset.v3')
}
// This historical audit pins the accepted v4 analysis implementation, independently of later
// safety-only ruleset upgrades. Refuse silently comparing another answer-letter implementation.
const v4AnalysisSha256 = 'ecaa66198040ad1a445c88a24902697013f50657c12f170acd25cbf44bef8ce6'
if (
  createHash('sha256')
    .update(await readFile(candidatePath))
    .digest('hex') !== v4AnalysisSha256
) {
  throw new Error('Candidate analysis must match the accepted v4 implementation')
}
const baseline = (await import(pathToFileURL(baselinePath).href)) as {
  analysisRules: (context: QualityRuleContext) => FindingDraft[]
}
const env = parse(await readFile(resolve(values['env-file'])))
// Prefer the dedicated reader when the local role-separation file is supplied.
const readerUrl = new URL('postgres://127.0.0.1')
readerUrl.username = env.CONTEXTA_MCP_READER_ROLE ?? ''
readerUrl.password = env.CONTEXTA_MCP_READER_PASSWORD ?? ''
readerUrl.hostname = env.CONTEXTA_DATABASE_HOST ?? '127.0.0.1'
readerUrl.port = env.CONTEXTA_DATABASE_PORT ?? '5432'
readerUrl.pathname = `/${env.CONTEXTA_DATABASE_NAME ?? 'contexta'}`
const databaseUrl = env.CONTEXTA_MCP_READER_ROLE ? readerUrl.href : env.DATABASE_URL
if (!databaseUrl) throw new Error('Missing reader credentials or DATABASE_URL in env file')
const sql = postgres(databaseUrl, {
  max: 1,
  connection: {
    default_transaction_read_only: true,
    application_name: 'quality-answer-letter-readonly-review',
  },
})
type Revision = {
  id: string
  lemma: string
  status: string
  purposeId: string
  themeId: string
  revisionNumber: number
  contentHash: string
  modules: unknown[]
}
const snapshot = await (async () => {
  try {
    return await sql.begin('isolation level repeatable read read only', async (tx) => {
      const [state] = await tx`
        select current_setting('transaction_read_only') as "readOnly",
          current_setting('transaction_isolation') as isolation,
          current_user as role, transaction_timestamp() as "snapshotAt"
      `
      if (state?.readOnly !== 'on') throw new Error('Database transaction is not read-only')
      const rows = await tx<Revision[]>`
        select r.id, w.lemma, r.status, r.purpose_id as "purposeId", r.theme_id as "themeId",
          r.revision_number as "revisionNumber", r.content_hash as "contentHash",
          coalesce((select json_agg(json_build_object(
            'moduleKey', m.module_key, 'moduleType', m.module_type,
            'schemaVersion', m.schema_version, 'position', m.position,
            'payload', m.payload, 'contentHash', m.content_hash
          ) order by m.position, m.module_key)
          from revision_content_modules m where m.word_revision_id = r.id
            and m.module_type in ('practice-set', 'deep-analysis')), '[]'::json) as modules
        from word_revisions r join words w on w.id = r.word_id
        where r.status in ('draft', 'in_review') and r.content_hash is not null
          and not exists (select 1 from word_revisions n
            where n.word_id = r.word_id and n.purpose_id = r.purpose_id
              and n.theme_id = r.theme_id and n.revision_number > r.revision_number)
        order by w.normalized_lemma, r.id
      `
      return { state, rows }
    })
  } finally {
    await sql.end()
  }
})()
const key = (finding: FindingDraft) => `${finding.locator.questionKey}|${finding.locator.field}`
const diffs: Array<{
  change: 'removed' | 'added' | 'changed'
  revisionId: string
  lemma: string
  purposeId: string
  themeId: string
  revisionNumber: number
  questionKey?: string
  field?: string
  answerLetter?: string
  before: FindingDraft | null
  after: FindingDraft | null
}> = []
let v3Findings = 0
let v4Findings = 0
let analyzedRevisions = 0
const missingModules: Array<{ revisionId: string; lemma: string; missing: string[] }> = []
for (const row of snapshot.rows) {
  const modules = row.modules.map(parseContentModule)
  const context = buildRuleContext(row.lemma, modules, null)
  if (!context.analysis || !context.practice) {
    missingModules.push({
      revisionId: row.id,
      lemma: row.lemma,
      missing: [
        !context.analysis ? 'deep-analysis' : '',
        !context.practice ? 'practice-set' : '',
      ].filter(Boolean),
    })
    continue
  }
  analyzedRevisions++
  const findings = (rules: typeof analysisRules) =>
    rules(context).filter((finding) => finding.ruleId === 'AN-ANSWER-LETTER')
  const before = new Map(findings(baseline.analysisRules).map((f) => [key(f), f]))
  const after = new Map(findings(analysisRules).map((f) => [key(f), f]))
  v3Findings += before.size
  v4Findings += after.size
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(id) ?? null
    const right = after.get(id) ?? null
    if (
      left &&
      right &&
      left.evidence === right.evidence &&
      JSON.stringify(left.locator) === JSON.stringify(right.locator)
    )
      continue
    const finding = right ?? left
    if (!finding) continue
    const question = context.practice.payload.questions.find(
      (q) => q.questionKey === finding.locator.questionKey,
    )
    const position =
      question?.questionType === 'single-choice.v1'
        ? question.options.find((o) => o.optionKey === question.answer.optionKey)?.position
        : undefined
    diffs.push({
      change: !left ? 'added' : !right ? 'removed' : 'changed',
      revisionId: row.id,
      lemma: row.lemma,
      purposeId: row.purposeId,
      themeId: row.themeId,
      revisionNumber: row.revisionNumber,
      questionKey: finding.locator.questionKey,
      field: finding.locator.field,
      answerLetter: position ? 'ABCD'[position - 1] : undefined,
      before: left,
      after: right,
    })
  }
}
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const removed = diffs.filter((d) => d.change === 'removed')
const added = diffs.filter((d) => d.change === 'added')
const changed = diffs.filter((d) => d.change === 'changed')
const gatePassed =
  missingModules.length === 0 &&
  added.length === 0 &&
  changed.length === 0 &&
  removed.length === 1 &&
  removed[0]?.lemma === 'hydrogen'
const report = {
  generatedAt: new Date().toISOString(),
  snapshot: snapshot.state,
  baseline: { path: baselinePath, sha256: digest(await readFile(baselinePath, 'utf8')) },
  candidate: { path: candidatePath, sha256: digest(await readFile(candidatePath, 'utf8')) },
  scope: 'Latest per (word, purpose, theme), status draft/in_review, non-null content_hash',
  revisions: snapshot.rows.length,
  analyzedRevisions,
  inputSha256: digest(JSON.stringify(snapshot.rows)),
  v3Findings,
  v4Findings,
  missingModules,
  removed: removed.length,
  added: added.length,
  changed: changed.length,
  gatePassed,
  diffs,
}
const out = resolve(values.out)
await mkdir(out, { recursive: true })
await writeFile(resolve(out, 'diff.json'), `${JSON.stringify(report, null, 2)}\n`)
const markdown = [
  '# AN-ANSWER-LETTER v3/v4 read-only comparison',
  '',
  `- Snapshot: ${snapshot.state?.snapshotAt}; read-only: ${snapshot.state?.readOnly}; isolation: ${snapshot.state?.isolation}; role: ${snapshot.state?.role}`,
  `- Latest revisions: ${report.revisions}; analyzed: ${analyzedRevisions}; missing modules: ${missingModules.length}`,
  `- v3 findings: ${v3Findings}; v4 findings: ${v4Findings}`,
  `- Removed: ${removed.length}; added: ${added.length}; changed: ${changed.length}`,
  `- Gate passed: ${gatePassed}`,
  '',
  '## Complete differences',
  '',
  ...diffs.flatMap((d) => [
    `### ${d.change}: ${d.lemma}`,
    '',
    `- Revision: ${d.revisionId} (v${d.revisionNumber})`,
    `- Purpose: ${d.purposeId}; theme: ${d.themeId}`,
    `- Question: ${d.questionKey}; field: ${d.field}; stored answer: ${d.answerLetter}`,
    `- Evidence: ${(d.after ?? d.before)?.evidence}`,
    `- Before: ${d.before?.messageZh ?? 'none'}`,
    `- After: ${d.after?.messageZh ?? 'none'}`,
    '',
  ]),
]
await writeFile(resolve(out, 'diff.md'), `${markdown.join('\n')}\n`)
console.log(JSON.stringify(report, null, 2))
if (!gatePassed) process.exitCode = 1
