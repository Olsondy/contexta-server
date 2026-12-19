import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SelectionProvenance } from '@/modules/content/generation/word-registration'
import type { ContentActor } from '@/modules/content/service-contracts'
import { normalizeLemma } from '@/modules/content/word-rules'

if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test' || !process.env.CONTEXTA_TEST_SCHEMA) {
  throw new Error('Word registration tests require the isolated contexta_test configuration')
}
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error('DATABASE_URL is required for Word registration tests')
process.env.BETTER_AUTH_SECRET ??= 'word-registration-integration-secret-at-least-32-characters'
const app = postgres(databaseUrl, { max: 1, prepare: false })

let db: typeof import('@/db/client')['db']
let content: typeof import('@/modules/content/service')
let registerSchemeWords: typeof import('@/modules/content/generation/word-registration')['registerSchemeWords']
let actor: ContentActor

const provenanceCases: { provenance: SelectionProvenance; expected: 'agent' | 'manual' }[] = [
  { provenance: { kind: 'agent_recommendation' }, expected: 'agent' },
  { provenance: { kind: 'operator_list' }, expected: 'manual' },
  {
    provenance: { kind: 'third_party_list', listSource: 'Operator supplied licensed list' },
    expected: 'manual',
  },
]

function schemeInput(lemmas: string[], provenance: SelectionProvenance) {
  return {
    references: lemmas.map((lemma) => ({
      entityType: 'content_word' as const,
      displayValue: lemma,
      normalizedValue: normalizeLemma(lemma),
    })),
    schemeTitle: 'Registration method test',
    purposeName: 'Vocabulary practice',
    approvalId: randomUUID(),
    provenance,
  }
}

async function storedWord(id: string) {
  const [word] = await app`select * from words where id = ${id}`
  if (!word) throw new Error('Missing Word registration fixture')
  return word
}

beforeAll(async () => {
  ;({ db } = await import('@/db/client'))
  content = await import('@/modules/content/service')
  ;({ registerSchemeWords } = await import('@/modules/content/generation/word-registration'))
  const [admin] = await app<{ id: string }[]>`
    select id from admin_users where role = 'admin' order by created_at limit 1
  `
  if (!admin) throw new Error('The integration database requires a bootstrap administrator')
  actor = { adminUserId: admin.id, role: 'admin', requestId: 'req_word_registration_method' }
})

afterAll(async () => {
  await app.end()
})

describe('scheme Word registration methods', () => {
  it.each(provenanceCases)(
    'stamps $expected for new $provenance.kind Words and preserves the registration audit',
    async ({ provenance, expected }) => {
      const prefix = randomUUID()
      const input = schemeInput(
        [`${prefix} First`, `${prefix} Second`, ` ${prefix} FIRST `],
        provenance,
      )
      const result = await db.transaction((tx) => registerSchemeWords(input, actor, tx))

      expect(result.newWordIds).toHaveLength(2)
      expect(result.words.map((word) => word.entityId)).toEqual(result.newWordIds)
      for (const wordId of result.newWordIds) {
        expect(await storedWord(wordId)).toMatchObject({
          registration_method: expected,
          created_by_admin_user_id: actor.adminUserId,
        })
      }
      const page = await content.listBaseWords({ query: prefix }, actor)
      expect(page.total).toBe(2)
      expect(page.items.every((word) => word.registrationMethod === expected)).toBe(true)
      const events = await app`
        select action, target_type, target_id, request_id, metadata
        from audit_logs where target_id = ${input.approvalId}
      `
      expect(events).toEqual([
        {
          action: 'words.registered_from_scheme',
          target_type: 'scheme_approval',
          target_id: input.approvalId,
          request_id: actor.requestId,
          metadata: {
            approvalId: input.approvalId,
            schemeTitle: input.schemeTitle,
            purposeName: input.purposeName,
            provenance: provenance.kind,
            ...(provenance.kind === 'third_party_list'
              ? { listSource: provenance.listSource }
              : {}),
            wordIds: result.newWordIds,
          },
        },
      ])
    },
  )

  it.each(provenanceCases)(
    'keeps manual and agent registration methods when $provenance.kind reuses Words',
    async ({ provenance }) => {
      const prefix = randomUUID()
      const { wordId: manualId } = await content.createWord({ lemma: `${prefix} Manual` }, actor)
      const initial = schemeInput([`${prefix} Agent`], { kind: 'agent_recommendation' })
      const { newWordIds } = await db.transaction((tx) => registerSchemeWords(initial, actor, tx))
      const agentId = newWordIds[0]
      if (!agentId) throw new Error('Missing Agent Word fixture')
      const ids = [manualId, agentId]
      const before = await Promise.all(ids.map(storedWord))
      const input = schemeInput([` ${prefix} MANUAL `, `${prefix} AGENT`], provenance)
      const result = await db.transaction((tx) => registerSchemeWords(input, actor, tx))
      expect(result.newWordIds).toEqual([])
      expect(result.words.map((word) => word.entityId)).toEqual(ids)
      expect(await Promise.all(ids.map(storedWord))).toEqual(before)
      expect(
        await app`select id from audit_logs where target_id = ${input.approvalId}`,
      ).toHaveLength(0)
      const page = await content.listBaseWords({ query: prefix }, actor)
      expect(page.total).toBe(2)
      for (const [index, method] of ['manual', 'agent'].entries()) {
        expect(page.items.find((word) => word.id === ids[index])?.registrationMethod).toBe(method)
      }

      // A mixed approval stamps only its new member.
      const mixed = schemeInput([`${prefix} Manual`, `${prefix} New`], provenance)
      const added = await db.transaction((tx) => registerSchemeWords(mixed, actor, tx))
      expect(added.newWordIds).toHaveLength(1)
      expect(added.words[0]?.entityId).toBe(manualId)
      const newId = added.newWordIds[0]
      if (!newId) throw new Error('Missing newly registered Word')
      expect((await storedWord(newId)).registration_method).toBe(
        provenance.kind === 'agent_recommendation' ? 'agent' : 'manual',
      )
      expect(await Promise.all(ids.map(storedWord))).toEqual(before)
    },
  )

  it.each(['manual', 'agent'] as const)(
    'preserves %s through edit, archive and restore, ignoring a client replacement',
    async (method) => {
      const lemma = randomUUID()
      const [word] = await app<{ id: string }[]>`
        insert into words (lemma, normalized_lemma, registration_method, created_by_admin_user_id)
        values (${lemma}, ${lemma}, ${method}, ${actor.adminUserId}) returning id
      `
      if (!word) throw new Error('Missing maintenance Word fixture')
      await content.updateWord(
        word.id,
        { lemma: `${lemma} Renamed`, registrationMethod: method === 'manual' ? 'agent' : 'manual' },
        actor,
      )
      expect((await storedWord(word.id)).registration_method).toBe(method)
      await content.setWordArchived(word.id, true, actor)
      expect(await storedWord(word.id)).toMatchObject({
        registration_method: method,
        archived_at: expect.any(Date),
      })
      await content.setWordArchived(word.id, false, actor)
      expect(await storedWord(word.id)).toMatchObject({
        registration_method: method,
        archived_at: null,
      })
      expect((await content.listBaseWords({ query: lemma }, actor)).items).toMatchObject([
        { id: word.id, registrationMethod: method },
      ])
    },
  )

  it('rolls back new registration and its audit with the approval transaction', async () => {
    const prefix = randomUUID()
    const { wordId } = await content.createWord({ lemma: `${prefix} Existing` }, actor)
    const before = await storedWord(wordId)
    const input = schemeInput([`${prefix} Existing`, `${prefix} New`], {
      kind: 'agent_recommendation',
    })
    const failure = new Error('Approval failed after Word registration')
    await expect(
      db.transaction(async (tx) => {
        const result = await registerSchemeWords(input, actor, tx)
        expect(result.newWordIds).toHaveLength(1)
        throw failure
      }),
    ).rejects.toBe(failure)
    expect(await storedWord(wordId)).toEqual(before)
    expect(
      await app`select id from words where normalized_lemma = ${`${prefix} new`}`,
    ).toHaveLength(0)
    expect(await app`select id from audit_logs where target_id = ${input.approvalId}`).toHaveLength(
      0,
    )
  })
})
