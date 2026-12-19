import { and, eq } from 'drizzle-orm'
import { db } from '@/db/client'
import { learningIdempotencyRecords } from '@/db/schema/learning-facts'
import type { DbTransaction } from '@/modules/audit/service'
import { LearningFactsError, requestHash } from '@/modules/learning-facts/domain'
import { lockRewardAccount } from './buddy-form-repository'

const sevenDays = 7 * 24 * 60 * 60_000
export async function mutateReward<T>(input: {
  accountId: string
  command: string
  key: string
  payload: unknown
  now: Date
  run: (tx: DbTransaction, replay: boolean) => Promise<T>
}): Promise<T> {
  return db.transaction(async (tx) => {
    await lockRewardAccount(tx, input.accountId)
    const [record] = await tx
      .select()
      .from(learningIdempotencyRecords)
      .where(
        and(
          eq(learningIdempotencyRecords.accountId, input.accountId),
          eq(learningIdempotencyRecords.command, input.command),
          eq(learningIdempotencyRecords.idempotencyKey, input.key),
        ),
      )
      .limit(1)
    const hash = requestHash(input.payload)
    if (record && record.expiresAt > input.now) {
      if (record.requestHash !== hash)
        throw new LearningFactsError('幂等键已用于其他请求', 'IDEMPOTENCY_KEY_CONFLICT')
      return input.run(tx, true)
    }
    if (record)
      await tx
        .delete(learningIdempotencyRecords)
        .where(eq(learningIdempotencyRecords.id, record.id))
    const result = await input.run(tx, false)
    await tx.insert(learningIdempotencyRecords).values({
      accountId: input.accountId,
      command: input.command,
      idempotencyKey: input.key,
      requestHash: hash,
      response: { accepted: true },
      createdAt: input.now,
      expiresAt: new Date(input.now.getTime() + sevenDays),
    })
    return result
  })
}
