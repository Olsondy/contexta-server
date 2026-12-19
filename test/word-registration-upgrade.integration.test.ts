import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import postgres from 'postgres'
import { afterAll, expect, it } from 'vitest'

if (process.env.CONTEXTA_DATABASE_NAME !== 'contexta_test' || !process.env.CONTEXTA_TEST_SCHEMA) {
  throw new Error('Word registration upgrade tests require isolated contexta_test')
}
const namespace = process.env.CONTEXTA_TEST_SCHEMA
const url = new URL(process.env.DATABASE_URL ?? '')
url.username = process.env.CONTEXTA_MIGRATOR_ROLE ?? ''
url.password = process.env.CONTEXTA_MIGRATOR_PASSWORD ?? ''
const owner = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
afterAll(async () => owner.end())

it('classifies confirmed historical Words once and keeps the same migration records and identities', async () => {
  const [admin] = await owner`select id from admin_users where role = 'admin' limit 1`
  if (!admin) throw new Error('Missing isolated administrator')
  await owner`alter table words drop column registration_method`
  const id = randomUUID()
  const lemma = `historical-${id}`
  const [historical] = await owner`
    insert into words (id,lemma,normalized_lemma,created_by_admin_user_id,archived_at)
    values (${id},${lemma},${lemma},${admin.id},now()) returning *`
  const ledger = await owner`select * from __drizzle_migrations order by id`
  const upgrade = (await readFile('scripts/db/upgrade-word-registration.sql', 'utf8'))
    .replaceAll('"public"', `"${namespace}"`)
    .replaceAll('public.', `${namespace}.`)
  await owner.unsafe(upgrade)
  const [upgraded] = await owner`select * from words where id = ${id}`
  expect(upgraded).toEqual({ ...historical, registration_method: 'agent' })
  expect(await owner`select * from __drizzle_migrations order by id`).toEqual(ledger)

  const manualId = randomUUID()
  await owner`
    insert into words (id,lemma,normalized_lemma,created_by_admin_user_id)
    values (${manualId},${manualId},${manualId},${admin.id})`
  const beforeRepeat = await owner`select * from words order by id`
  expect(beforeRepeat.find((word) => word.id === manualId)?.registration_method).toBe('manual')
  await owner.unsafe(upgrade)
  expect(await owner`select * from words order by id`).toEqual(beforeRepeat)
  expect(await owner`select * from __drizzle_migrations order by id`).toEqual(ledger)
  await expect(
    owner`update words set registration_method = 'other' where id = ${id}`,
  ).rejects.toMatchObject({ code: '23514' })
  await expect(
    owner`update words set registration_method = null where id = ${id}`,
  ).rejects.toMatchObject({ code: '23502' })
})
