import 'dotenv/config'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import postgres from 'postgres'
import { stableGenerationHash } from '@/modules/content/generation/stable-hash'

export const IPA_DICT_COMMIT = '972cd67dd5f96bc5660e28070cde26e3928abcd7'
export const IPA_DICT_REPOSITORY = 'https://github.com/open-dict-data/ipa-dict'

const dictionaryFiles = {
  us: 'data/en_US.txt',
  uk: 'data/en_UK.txt',
} as const

type Accent = keyof typeof dictionaryFiles
type Pronunciation = { ipa: string; us: string; uk: string }
type RevisionModule = {
  moduleKey: string
  moduleType: string
  schemaVersion: string
  position: number
  payload: Record<string, unknown>
  contentHash: string
}
type RevisionRow = {
  revisionId: string
  wordId: string
  lemma: string
  normalizedLemma: string
  contentHash: string | null
  contentStandardKey: string | null
  contentStandardVersion: string | null
  modules: RevisionModule[]
}
type Candidate = {
  revisionId: string
  wordId: string
  lemma: string
  normalizedLemma: string
  moduleKey: string
  old: Pronunciation
  next: Pronunciation
  oldContentHash: string | null
  nextContentHash: string
  oldModuleHash: string
  nextModuleHash: string
  source: { repository: string; commit: string; files: Record<Accent, string> }
  reason: string
}
type Skipped = {
  revisionId: string
  lemma: string
  normalizedLemma: string
  reason: string
  old: Pronunciation | null
}

function normalizeLemma(value: string): string {
  return value.normalize('NFKC').trim().toLocaleLowerCase('en-US')
}

/** Detect the observed respelling shape without imposing a brittle IPA character allowlist. */
export function looksLikeRespelling(value: string): boolean {
  const text = value.trim()
  if (!text || /[\u0250-\u02ff\u1d00-\u1dff]/u.test(text)) return false
  return /\b[A-Z][A-Za-z]*(?:-[A-Za-z]+)+\b/u.test(text)
}

function parseDictionary(text: string): Map<string, string[]> {
  const result = new Map<string, string[]>()
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue
    const separator = line.indexOf('\t')
    if (separator < 1) throw new Error(`Invalid ipa-dict row: ${line.slice(0, 80)}`)
    const entry = normalizeLemma(line.slice(0, separator))
    const ipa = line.slice(separator + 1).trim()
    if (!entry || !ipa) continue
    const values = result.get(entry) ?? []
    if (!values.includes(ipa)) values.push(ipa)
    result.set(entry, values)
  }
  return result
}

async function loadDictionaries(directory: string) {
  await mkdir(directory, { recursive: true })
  const values = {} as Record<Accent, Map<string, string[]>>
  const checksums = {} as Record<Accent, string>
  for (const accent of Object.keys(dictionaryFiles) as Accent[]) {
    const filename = dictionaryFiles[accent].split('/').at(-1)
    if (!filename) throw new Error(`Invalid dictionary filename for ${accent}`)
    const path = resolve(directory, filename)
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch {
      const url = `${IPA_DICT_REPOSITORY}/raw/${IPA_DICT_COMMIT}/${dictionaryFiles[accent]}`
      const response = await fetch(url)
      if (!response.ok) throw new Error(`Unable to download ${url}: ${response.status}`)
      text = await response.text()
      await writeFile(path, text, 'utf8')
    }
    values[accent] = parseDictionary(text)
    checksums[accent] = createHash('sha256').update(text).digest('hex')
  }
  return { values, checksums }
}

function requireDatabaseUrl(): string {
  const value = process.env.DATABASE_URL
  if (!value) throw new Error('DATABASE_URL is required; run from a checkout with .env')
  return value
}

async function loadDrafts(sql: postgres.Sql): Promise<RevisionRow[]> {
  return sql<RevisionRow[]>`
    select
      wr.id as "revisionId",
      wr.word_id as "wordId",
      w.lemma,
      w.normalized_lemma as "normalizedLemma",
      wr.content_hash as "contentHash",
      wr.content_standard_key as "contentStandardKey",
      wr.content_standard_version as "contentStandardVersion",
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'moduleKey', rcm.module_key,
              'moduleType', rcm.module_type,
              'schemaVersion', rcm.schema_version,
              'position', rcm.position,
              'payload', rcm.payload,
              'contentHash', rcm.content_hash
            ) order by rcm.position
          )
          from revision_content_modules rcm
          where rcm.word_revision_id = wr.id
        ),
        '[]'::jsonb
      ) as modules
    from word_revisions wr
    join words w on w.id = wr.word_id
    where wr.status = 'draft'
    order by w.normalized_lemma, wr.id
  `
}

function pronunciationFromModule(
  row: RevisionRow,
): { module: RevisionModule; pronunciation: Pronunciation } | null {
  const module = row.modules.find((item) => item.moduleType === 'pronunciation')
  if (!module) return null
  const payload = module.payload
  if (
    typeof payload.ipa !== 'string' ||
    typeof payload.us !== 'string' ||
    typeof payload.uk !== 'string'
  )
    return null
  return { module, pronunciation: { ipa: payload.ipa, us: payload.us, uk: payload.uk } }
}

function dictionaryValue(
  values: Map<string, string[]>,
  lemma: string,
): { value?: string; reason?: string } {
  const matches = values.get(normalizeLemma(lemma)) ?? []
  if (matches.length === 1) return { value: matches[0] }
  if (matches.length === 0) return { reason: 'dictionary_missing' }
  return { reason: `dictionary_ambiguous:${matches.length}` }
}

function buildResult(
  row: RevisionRow,
  dictionaries: Record<Accent, Map<string, string[]>>,
): Candidate | Skipped | null {
  const parsed = pronunciationFromModule(row)
  if (!parsed) {
    return {
      revisionId: row.revisionId,
      lemma: row.lemma,
      normalizedLemma: row.normalizedLemma,
      reason: 'pronunciation_module_missing_or_invalid',
      old: null,
    }
  }
  const { module, pronunciation } = parsed
  if (!looksLikeRespelling(pronunciation.us) && !looksLikeRespelling(pronunciation.uk)) return null
  if (!row.contentStandardKey || !row.contentStandardVersion) {
    return {
      revisionId: row.revisionId,
      lemma: row.lemma,
      normalizedLemma: row.normalizedLemma,
      reason: 'content_standard_missing',
      old: pronunciation,
    }
  }
  const us = dictionaryValue(dictionaries.us, row.normalizedLemma)
  const uk = dictionaryValue(dictionaries.uk, row.normalizedLemma)
  if (!us.value || !uk.value) {
    return {
      revisionId: row.revisionId,
      lemma: row.lemma,
      normalizedLemma: row.normalizedLemma,
      reason: [us.reason, uk.reason].filter(Boolean).join(';'),
      old: pronunciation,
    }
  }
  const nextPayload = { ...module.payload, us: us.value, uk: uk.value }
  const nextModule = {
    moduleKey: module.moduleKey,
    moduleType: module.moduleType,
    schemaVersion: module.schemaVersion,
    position: module.position,
    payload: nextPayload,
  }
  const nextModuleHash = stableGenerationHash(nextModule)
  const nextModules = row.modules.map((item) =>
    item.moduleKey === module.moduleKey ? { ...nextModule, contentHash: nextModuleHash } : item,
  )
  const nextContentHash = stableGenerationHash({
    contentStandardRef: {
      standardKey: row.contentStandardKey,
      standardVersion: row.contentStandardVersion,
    },
    modules: nextModules,
  })
  return {
    revisionId: row.revisionId,
    wordId: row.wordId,
    lemma: row.lemma,
    normalizedLemma: row.normalizedLemma,
    moduleKey: module.moduleKey,
    old: pronunciation,
    next: { ipa: pronunciation.ipa, us: us.value, uk: uk.value },
    oldContentHash: row.contentHash,
    nextContentHash,
    oldModuleHash: module.contentHash,
    nextModuleHash,
    source: { repository: IPA_DICT_REPOSITORY, commit: IPA_DICT_COMMIT, files: dictionaryFiles },
    reason: 'respelling_replaced_with_pinned_ipa_dictionary_values',
  }
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

function sqlJson(value: unknown): string {
  return `${sqlString(JSON.stringify(value))}::jsonb`
}

function buildSql(
  candidates: Candidate[],
  runId: string,
  checksums: Record<Accent, string>,
): string {
  const lines = [
    '-- Generated by scripts/content-repair/repair-pronunciation.ts',
    `-- ipa-dict commit: ${IPA_DICT_COMMIT}`,
    `-- run id: ${runId}`,
    `-- dictionary sha256: ${JSON.stringify(checksums)}`,
    'begin;',
    "set local lock_timeout = '5s';",
  ]
  for (const candidate of candidates) {
    lines.push(
      `do $repair$\n` +
        `declare\n  module_rows integer;\n  projection_rows integer;\n  revision_rows integer;\n` +
        `begin\n` +
        `  update revision_content_modules\n` +
        `  set payload = ${sqlJson(candidate.next)}, content_hash = ${sqlString(candidate.nextModuleHash)}\n` +
        `  where word_revision_id = ${sqlString(candidate.revisionId)}\n` +
        `    and module_key = ${sqlString(candidate.moduleKey)}\n` +
        `    and content_hash = ${sqlString(candidate.oldModuleHash)}\n` +
        `    and exists (select 1 from word_revisions where id = ${sqlString(candidate.revisionId)} and status = 'draft' and content_hash ${candidate.oldContentHash ? `= ${sqlString(candidate.oldContentHash)}` : 'is null'});\n` +
        `  get diagnostics module_rows = row_count;\n` +
        `  if module_rows <> 1 then raise exception 'pronunciation repair module guard failed for ${candidate.revisionId}'; end if;\n` +
        `  update word_revision_generated_contents\n` +
        `  set pronunciation_text = ${sqlJson(candidate.next)}\n` +
        `  where word_revision_id = ${sqlString(candidate.revisionId)};\n` +
        `  get diagnostics projection_rows = row_count;\n` +
        `  if projection_rows <> 1 then raise exception 'pronunciation repair projection missing for ${candidate.revisionId}'; end if;\n` +
        `  update word_revisions\n` +
        `  set content_hash = ${sqlString(candidate.nextContentHash)}, updated_at = now()\n` +
        `  where id = ${sqlString(candidate.revisionId)} and status = 'draft' and content_hash ${candidate.oldContentHash ? `= ${sqlString(candidate.oldContentHash)}` : 'is null'};\n` +
        `  get diagnostics revision_rows = row_count;\n` +
        `  if revision_rows <> 1 then raise exception 'pronunciation repair revision guard failed for ${candidate.revisionId}'; end if;\n` +
        `  insert into audit_logs (actor_admin_user_id, action, target_type, target_id, metadata, request_id)\n` +
        `  values (null, 'content.pronunciation_repaired', 'word_revision', ${sqlString(candidate.revisionId)}, ${sqlJson({ runId, wordId: candidate.wordId, lemma: candidate.lemma, reason: candidate.reason, source: candidate.source, old: candidate.old, new: candidate.next, oldContentHash: candidate.oldContentHash, newContentHash: candidate.nextContentHash })}, ${sqlString(runId)});\n` +
        `end $repair$;`,
    )
  }
  lines.push('commit;', '')
  return lines.join('\n')
}

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    sql: { type: 'string' },
    'dictionary-dir': { type: 'string', default: '.local/content-repair/ipa-dict' },
    help: { type: 'boolean', default: false },
  },
})
if (values.help) {
  console.error(
    'Usage: pnpm content:repair-pronunciation [--out <report.json>] [--sql <repair.sql>] [--dictionary-dir <dir>]',
  )
  process.exit(0)
}

const runId = randomUUID()
const dictionary = await loadDictionaries(
  resolve(values['dictionary-dir'] ?? '.local/content-repair/ipa-dict'),
)
const sql = postgres(requireDatabaseUrl(), { max: 1, prepare: false })
try {
  const rows = await loadDrafts(sql)
  const candidates: Candidate[] = []
  const skipped: Skipped[] = []
  let clean = 0
  for (const row of rows) {
    const result = buildResult(row, dictionary.values)
    if (!result) clean += 1
    else if ('next' in result) candidates.push(result)
    else skipped.push(result)
  }
  const report = {
    schemaVersion: 'pronunciation-repair-report.v1',
    runId,
    generatedAt: new Date().toISOString(),
    draftCount: rows.length,
    cleanCount: clean,
    candidateCount: candidates.length,
    skippedCount: skipped.length,
    dictionary: {
      repository: IPA_DICT_REPOSITORY,
      commit: IPA_DICT_COMMIT,
      files: dictionaryFiles,
      sha256: dictionary.checksums,
    },
    candidates,
    skipped,
  }
  const reportPath = resolve(values.out ?? '.local/content-repair/pronunciation-report.json')
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  if (values.sql) {
    const sqlPath = resolve(values.sql)
    await mkdir(dirname(sqlPath), { recursive: true })
    await writeFile(sqlPath, buildSql(candidates, runId, dictionary.checksums), 'utf8')
  }
  console.log(
    JSON.stringify(
      {
        report: reportPath,
        sql: values.sql ? resolve(values.sql) : null,
        runId,
        draftCount: rows.length,
        cleanCount: clean,
        candidateCount: candidates.length,
        skippedCount: skipped.length,
      },
      null,
      2,
    ),
  )
} finally {
  await sql.end({ timeout: 5 })
}
