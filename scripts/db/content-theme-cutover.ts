import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type postgres from 'postgres'

type Connection = postgres.Sql
export const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Sorted row hashes ignore physical column order and preserve every business field. */
export async function captureData(connection: Connection) {
  const tables = await connection<{ name: string }[]>`
    select tablename as name from pg_tables where schemaname=current_schema() order by tablename`
  const result: Record<string, { count: number; hash: string }> = {}
  for (const { name } of tables) {
    const [row] = await connection.unsafe<{ count: number; hash: string }[]>(
      `select count(*)::int as count,
        md5(coalesce(string_agg(md5((to_jsonb(t)${name === 'words' ? "-'source_id'" : ''})::text),'' order by md5((to_jsonb(t)${name === 'words' ? "-'source_id'" : ''})::text)),'')) as hash
       from "${name}" t`,
    )
    if (!row) throw new Error(`Cannot fingerprint ${name}`)
    result[name] = row
  }
  return result
}

export async function captureRegistration(connection: Connection) {
  const [column] = await connection`
    select 1 from information_schema.columns where table_schema=current_schema()
      and table_name='words' and column_name='source_id'`
  return column
    ? await connection`
        select w.id as word_id,w.lemma,w.source_id,to_jsonb(s) as registration_source
        from words w left join content_sources s on s.id=w.source_id order by w.id`
    : null
}

export async function captureOwnership(connection: Connection) {
  return {
    books: await connection`select id,purpose_id,theme_id from wordbooks order by id`,
    revisions: await connection`select id,word_id,purpose_id,theme_id,theme_scope_revision_id,
      creation_method from word_revisions order by id`,
    groups:
      await connection`select to_jsonb(g) as data from generation_batch_purposes g order by id`,
    migrationEvidence: await connection`select id,target_id,metadata from audit_logs
      where action='generation_batch_purpose.ownership_migrated'
        and target_type='generation_batch_purpose' order by id`,
    pendingProposals: await connection`select id,content_hash,
      'REQUIRES_NEW_THEME_CONFIRMED_PROPOSAL' as disposition from agent_proposals
      where status='pending' and kind='scheme_draft'
        and exists(select 1 from jsonb_array_elements(body->'purposePlans') p
          where p->'theme' is null or p->'theme'='null'::jsonb) order by id`,
  }
}

export type CutoverManifest = {
  operation: string
  database: string
  actorId: string
  backupSha256: string
  data: Awaited<ReturnType<typeof captureData>>
  registrationHash: string
  registrationCount: number
  ownership: Awaited<ReturnType<typeof captureOwnership>>
}

/**
 * Apply is one atomic unit. It refuses stale manifests and active work, preserves all rows,
 * and records an archive hash. Frozen snapshots and the migration ledger are never rewritten.
 */
export async function applyContentThemeCutover(
  connection: Connection,
  manifest: CutoverManifest,
  registration: unknown,
  options: { rollback?: boolean } = {},
) {
  if (fingerprint(registration) !== manifest.registrationHash)
    throw new Error('Registration archive fingerprint mismatch')
  const ddl = await readFile('scripts/db/finalize-content-theme-structure.sql', 'utf8')
  const manifestHash = fingerprint(manifest)
  const rehearsalRollback = new Error('Cutover rehearsal rollback')
  const outcome = await connection
    .begin(async (tx) => {
      await tx`set local lock_timeout='10s'`
      await tx`set local statement_timeout='120s'`
      await tx`select pg_advisory_xact_lock(hashtext('contexta:content-theme-cutover'))`
      const [existing] = await tx`select metadata from audit_logs
      where action='content_theme.cutover_completed' and request_id=${manifest.operation}`
      if (existing) {
        if (existing.metadata.manifestHash !== manifestHash)
          throw new Error('Operation already applied with another manifest')
        const current = await captureData(tx as unknown as Connection)
        for (const [name, before] of Object.entries(manifest.data)) {
          if (name !== 'audit_logs' && fingerprint(current[name]) !== fingerprint(before))
            throw new Error(`Post-cutover data drift: ${name}`)
        }
        return { applied: false, manifestHash }
      }
      const tables = await tx<{ name: string }[]>`
      select tablename as name from pg_tables where schemaname=current_schema() order by tablename`
      for (const { name } of tables)
        await tx.unsafe(`lock table "${name}" in access exclusive mode`)
      const currentRegistration = await captureRegistration(tx as unknown as Connection)
      if (fingerprint(currentRegistration) !== manifest.registrationHash)
        throw new Error('Stale registration manifest')
      if (
        fingerprint(await captureData(tx as unknown as Connection)) !==
          fingerprint(manifest.data) ||
        fingerprint(await captureOwnership(tx as unknown as Connection)) !==
          fingerprint(manifest.ownership)
      )
        throw new Error('Stale cutover manifest; preview again')
      const [database] = await tx`select current_database() as name`
      if (database?.name !== manifest.database) throw new Error('Manifest targets another database')
      await tx.unsafe(ddl)
      if (
        fingerprint(await captureData(tx as unknown as Connection)) !== fingerprint(manifest.data)
      )
        throw new Error('Cutover changed business data')
      await tx`insert into audit_logs(actor_admin_user_id,action,target_type,request_id,metadata)
      values(${manifest.actorId},'content_theme.cutover_completed','content_theme',
        ${manifest.operation},${tx.json({
          manifestHash,
          registrationHash: manifest.registrationHash,
          registrationCount: manifest.registrationCount,
          backupSha256: manifest.backupSha256,
          blockedProposals: manifest.ownership.pendingProposals,
        })}::jsonb)`
      if (options.rollback) {
        throw rehearsalRollback
      }
      return { applied: true, manifestHash }
    })
    .catch((error: unknown) => {
      if (error === rehearsalRollback) return { applied: false, manifestHash, rolledBack: true }
      throw error
    })
  return outcome ?? { applied: false, manifestHash, rolledBack: true }
}
