import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runLearnerIdentityMaintenance } from '../scripts/learner-identity/maintenance'
import { createTestContentTheme } from './fixtures/content-theme'
import { createIsolatedLearnerRepository } from './fixtures/isolated-learner-repository'
import { ensureTestLearningPurpose } from './fixtures/learning-purpose'

vi.hoisted(() => {
  process.env.LEARNER_IDENTITY_SECRET_KEY = Buffer.alloc(32, 9).toString('base64')
})

const appSql = postgres(process.env.DATABASE_URL ?? '', { max: 3, prepare: false })
const migratorUrl = new URL(process.env.DATABASE_URL ?? '')
migratorUrl.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
migratorUrl.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
const migrator = postgres(migratorUrl.toString(), { max: 1, prepare: false })

let production: typeof import('@/modules/learner-identity/production')
let repository: ReturnType<typeof createIsolatedLearnerRepository>
const resolveIdentity = vi.fn(async (subject: string) => ({
  provider: 'wechat' as const,
  providerAppId: 'maintenance-integration',
  providerSubject: subject,
}))
const report = vi.fn()
const fixture = { wordId: '', bookId: '', revisionId: '', releaseId: '', itemId: '' }

beforeAll(async () => {
  const repositoryModule = await import('@/modules/learner-identity/repository')
  repository = createIsolatedLearnerRepository(appSql)
  // Only redirect schema-qualified security-definer calls to the private test schema.
  // All production Participants and repository transactions remain real.
  vi.spyOn(repositoryModule, 'createDrizzleLearnerAccountRepository').mockReturnValue(repository)
  production = await import('@/modules/learner-identity/production')
  const [admin] = await appSql<{ id: string }[]>`select id from admin_users limit 1`
  if (!admin) throw new Error('Missing integration administrator')
  const [source] = await appSql<{ id: string }[]>`
    insert into content_sources(name,kind,license_note,created_by_admin_user_id)
    values (${randomUUID()},'manual','Original integration fixture',${admin.id}) returning id`
  if (!source) throw new Error('Missing source')
  const { themeId, scopeId } = await createTestContentTheme(appSql, admin.id)
  const purpose = await ensureTestLearningPurpose(appSql)
  const [book] = await appSql<{ id: string }[]>`
    insert into wordbooks(code,name,title_en,purpose_id,theme_id,cover_preset_key,created_by_admin_user_id)
    values (${randomUUID()},'Maintenance','Maintenance',${purpose.id},${themeId},'arch-book',${admin.id}) returning id`
  const lemma = randomUUID()
  const [word] = await appSql<{ id: string }[]>`
    insert into words(lemma,normalized_lemma,created_by_admin_user_id)
    values (${lemma},${lemma},${admin.id}) returning id`
  if (!book || !word) throw new Error('Missing content fixture')
  const [revision] = await appSql<{ id: string }[]>`
    insert into word_revisions(word_id,purpose_id,theme_id,theme_scope_revision_id,creation_method,revision_number,created_by_admin_user_id)
    values (${word.id},${purpose.id},${themeId},${scopeId},'manual',1,${admin.id}) returning id`
  const [release] = await appSql<{ id: string }[]>`
    insert into wordbook_releases(wordbook_id,environment,version,created_by_admin_user_id)
    values (${book.id},'local',1,${admin.id}) returning id`
  if (!revision || !release) throw new Error('Missing revision fixture')
  const [item] = await appSql<{ id: string }[]>`
    insert into wordbook_release_items(release_id,word_id,word_revision_id,position,snapshot_schema_version,snapshot_hash,content_snapshot,frozen_at)
    values (${release.id},${word.id},${revision.id},1,'release-content-snapshot.v1',${'a'.repeat(64)},'{}',now()) returning id`
  if (!item) throw new Error('Missing release item')
  Object.assign(fixture, {
    wordId: word.id,
    bookId: book.id,
    revisionId: revision.id,
    releaseId: release.id,
    itemId: item.id,
  })
})

afterAll(async () => {
  vi.restoreAllMocks()
  await appSql.end()
  await migrator.end()
})

function createService() {
  return production.createProductionLearnerIdentityService({
    wechatAdapter: { resolveIdentity },
  })
}

async function run(command: 'finalize-closures' | 'prune-records') {
  resolveIdentity.mockClear()
  const code = await runLearnerIdentityMaintenance([command], { report })
  expect(resolveIdentity).not.toHaveBeenCalled()
  return code
}

async function closure() {
  const service = createService()
  const subject = randomUUID()
  const login = await service.loginWithWechat(subject)
  const reauth = await service.loginWithWechat(subject, 'accountClosure')
  if (login.purpose !== 'login' || reauth.purpose !== 'accountClosure') {
    throw new Error('Missing closure credentials')
  }
  const request = await service.initiateClosure({
    closureReauthToken: reauth.closureReauthToken,
    confirmed: true,
    idempotencyKey: randomUUID(),
  })
  return { service, request, accountId: login.account.id, subject }
}

async function makeDue(requestId: string) {
  await migrator`update learner_closure_requests
    set requested_at=now()-interval '8 days', scheduled_for=now()-interval '1 day',
      finalization_available_at=now()-interval '1 second'
    where id=${requestId}`
}

describe('scheduled learner identity operations on PostgreSQL', () => {
  it('closes due accounts through production Participants and preserves cancelled/future requests', async () => {
    const due = await closure()
    const future = await closure()
    const cancelled = await closure()
    const action = await cancelled.service.loginWithWechat(cancelled.subject)
    if (action.purpose !== 'closureAction') throw new Error('Missing cancellation token')
    await cancelled.service.cancelClosure({
      closureRequestId: cancelled.request.id,
      closureActionToken: action.closureActionToken,
      idempotencyKey: randomUUID(),
    })
    await makeDue(due.request.id)
    const [session] = await appSql<{ id: string }[]>`
      insert into learning_training_sessions(account_id,environment,wordbook_id,word_id,release_id,release_item_id,word_revision_id,
        snapshot_schema_version,snapshot_hash,content_snapshot,question_count,status,completed_at)
      values (${due.accountId},'local',${fixture.bookId},${fixture.wordId},${fixture.releaseId},${fixture.itemId},${fixture.revisionId},
        'release-content-snapshot.v1',${'a'.repeat(64)},'{}',1,'completed',now()) returning id`
    if (!session) throw new Error('Missing session fixture')
    await appSql`insert into learning_events(account_id,session_id,type,occurred_at)
      values (${due.accountId},${session.id},'complete',now())`
    await appSql`insert into learning_bookmarks(account_id,word_id,context_wordbook_id,created_at,updated_at)
      values (${due.accountId},${fixture.wordId},${fixture.bookId},now(),now())`
    await appSql`insert into learning_current_wordbooks(account_id,wordbook_id,updated_at)
      values (${due.accountId},${fixture.bookId},now())`
    const codes = await Promise.all([run('finalize-closures'), run('finalize-closures')])
    expect(codes).toEqual([0, 0])
    expect(await due.service.getAccount(due.accountId)).toMatchObject({ status: 'closed' })
    expect(await future.service.getAccount(future.accountId)).toMatchObject({
      status: 'closurePending',
    })
    expect(await cancelled.service.getAccount(cancelled.accountId)).toMatchObject({
      status: 'active',
    })
    const [history] = await appSql`
      select e.account_id, e.anonymous_subject_id, s.account_id as session_account_id,
        s.anonymous_subject_id as session_subject
      from learning_events e join learning_training_sessions s on s.id=e.session_id
      where e.session_id=${session.id}`
    expect(history).toMatchObject({ account_id: null, session_account_id: null })
    expect(history?.anonymous_subject_id).toBeTruthy()
    expect(history?.session_subject).toBe(history?.anonymous_subject_id)
    const [counts] = await appSql`select
      (select count(*)::int from learning_bookmarks where account_id=${due.accountId}) as bookmarks,
      (select count(*)::int from learning_current_wordbooks where account_id=${due.accountId}) as current_book,
      (select count(*)::int from learner_profiles where account_id=${due.accountId}) as profiles,
      (select count(*)::int from learner_external_identities where account_id=${due.accountId}) as identities,
      (select count(*)::int from learner_client_sessions where account_id=${cancelled.accountId} and revoked_at is null) as cancelled_sessions`
    expect(counts).toEqual({
      bookmarks: 0,
      current_book: 0,
      profiles: 0,
      identities: 0,
      cancelled_sessions: 0,
    })
    const completed =
      await appSql`select * from learner_closure_requests where id=${due.request.id}`
    const events = await appSql`select * from learning_events where session_id=${session.id}`
    const participantStates = await appSql`select * from learner_closure_participant_states
      where closure_request_id=${due.request.id} order by participant_key`
    expect(await run('finalize-closures')).toBe(0)
    expect(await appSql`select * from learner_closure_requests where id=${due.request.id}`).toEqual(
      completed,
    )
    expect(await appSql`select * from learning_events where session_id=${session.id}`).toEqual(
      events,
    )
    expect(
      await appSql`select * from learner_closure_participant_states
      where closure_request_id=${due.request.id} order by participant_key`,
    ).toEqual(participantStates)
    const replacement = await createService().resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'maintenance-integration',
      providerSubject: due.subject,
    })
    expect(replacement.account.id).not.toBe(due.accountId)
    expect(replacement.created).toBe(true)
  })

  it('defers Participant failures, respects backoff and recovers an expired lease', async () => {
    const due = await closure()
    await makeDue(due.request.id)
    const failure = vi.spyOn(repository, 'markClosureParticipantCompleted')
    failure.mockRejectedValueOnce(new Error('injected database failure with sensitive parameters'))
    expect(await run('finalize-closures')).toBe(1)
    expect(await due.service.getAccount(due.accountId)).toMatchObject({
      status: 'closurePending',
    })
    const [deferred] = await appSql`select status,attempts,last_failure_code,
      finalization_available_at>now() as waiting from learner_closure_requests where id=${due.request.id}`
    expect(deferred).toMatchObject({ status: 'pending', attempts: 1, waiting: true })
    expect(await run('finalize-closures')).toBe(0)
    expect(
      await appSql`select attempts from learner_closure_requests where id=${due.request.id}`,
    ).toEqual([{ attempts: 1 }])
    // Simulate a killed invocation: the next cycle must respect an active lease.
    await migrator`update learner_closure_requests set status='finalizing',
      finalizing_at=now(),finalization_available_at=now()+interval '5 minutes' where id=${due.request.id}`
    expect(await run('finalize-closures')).toBe(0)
    await migrator`update learner_closure_requests set
      finalization_available_at=now()-interval '1 second' where id=${due.request.id}`
    expect(await run('finalize-closures')).toBe(0)
    expect(await due.service.getAccount(due.accountId)).toMatchObject({ status: 'closed' })
    failure.mockRestore()
  })

  it('keeps each cycle at the service batch limit and drains the remainder next cycle', async () => {
    const pending = []
    for (let index = 0; index < 11; index += 1) {
      const entry = await closure()
      await makeDue(entry.request.id)
      pending.push(entry.request.id)
    }
    expect(await run('finalize-closures')).toBe(0)
    expect(
      await appSql`select count(*)::int as total from learner_closure_requests
      where id in ${appSql(pending)} and status='completed'`,
    ).toEqual([{ total: 10 }])
    expect(await run('finalize-closures')).toBe(0)
    expect(
      await appSql`select count(*)::int as total from learner_closure_requests
      where id in ${appSql(pending)} and status='completed'`,
    ).toEqual([{ total: 11 }])
  })

  it('removes only expired identity records and retains anonymous proof and content audit', async () => {
    const { account } = await createService().resolveProviderAccount({
      provider: 'wechat',
      providerAppId: 'maintenance-integration',
      providerSubject: randomUUID(),
    })
    const now = new Date()
    for (const [action, retainUntil] of [
      ['learner.maintenance.expired', new Date(now.getTime() - 1_000)],
      ['learner.maintenance.retained', new Date(now.getTime() + 60_000)],
    ] as const) {
      await repository.appendLearnerEvent({
        accountId: account.id,
        actor: 'system',
        action,
        occurredAt: new Date(now.getTime() - 86_400_000),
        retainUntil,
      })
    }
    const auditId = randomUUID()
    await appSql`insert into audit_logs(id,action,target_type,target_id,metadata)
      values (${auditId},'content.maintenance_fixture','word',${fixture.wordId},'{}')`
    const proofs =
      await appSql`select * from learner_anonymous_closure_facts order by tombstone_account_id`
    expect(proofs.length).toBeGreaterThan(0)
    expect(await run('prune-records')).toBe(0)
    expect(
      await appSql`select action from learner_identity_events
        where account_id=${account.id} and action like 'learner.maintenance.%'`,
    ).toEqual([{ action: 'learner.maintenance.retained' }])
    expect(
      await appSql`select * from learner_anonymous_closure_facts order by tombstone_account_id`,
    ).toEqual(proofs)
    expect(await appSql`select id from audit_logs where id=${auditId}`).toEqual([{ id: auditId }])
    expect(await run('prune-records')).toBe(0)
  })
})
