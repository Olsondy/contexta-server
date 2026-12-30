import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { ObjectStorageError, type ObjectStorageProvider } from './provider'

const stateSchema = z.strictObject({
  schemaVersion: z.literal('object-storage-capacity.v1'),
  checkedAt: z.iso.datetime(),
  writesAllowed: z.boolean(),
  retryWhen: z.string().min(1),
  singleFailureDomain: z.literal(true),
  disk: z.strictObject({
    usedPercent: z.number().min(0).max(100),
    warningPercent: z.literal(70),
    blockPercent: z.literal(80),
  }),
  media: z.strictObject({
    bytes: z.number().int().nonnegative(),
    evaluateAtBytes: z.number().int().positive(),
    hardPlanningAtBytes: z.number().int().positive(),
  }),
  monthlyEgress: z.strictObject({
    month: z.string().regex(/^\d{4}-\d{2}$/u),
    bytes: z.number().int().nonnegative(),
    warningAtBytes: z.number().int().positive(),
    migrationAtBytes: z.number().int().positive(),
    measurementIncomplete: z.boolean(),
  }),
  alerts: z.array(z.string()),
})

export class CapacityGuardedObjectStorageProvider implements ObjectStorageProvider {
  readonly adapterKey: string

  constructor(
    private readonly delegate: ObjectStorageProvider,
    private readonly stateFile: string,
    private readonly now: () => Date = () => new Date(),
    private readonly maxStateAgeMs = 15 * 60_000,
  ) {
    this.adapterKey = delegate.adapterKey
  }

  get multipartTransfer() {
    const transfer = this.delegate.multipartTransfer
    if (!transfer) return undefined
    return {
      ...transfer,
      create: async (key: string) => {
        await this.assertWritable()
        return transfer.create(key)
      },
      sign: async (...args: Parameters<typeof transfer.sign>) => {
        await this.assertWritable()
        return transfer.sign(...args)
      },
      complete: async (...args: Parameters<typeof transfer.complete>) => {
        await this.assertWritable()
        return transfer.complete(...args)
      },
    }
  }

  async assertWritable(): Promise<void> {
    try {
      const state = stateSchema.parse(JSON.parse(await readFile(this.stateFile, 'utf8')))
      const ageMs = this.now().getTime() - new Date(state.checkedAt).getTime()
      if (ageMs < 0 || ageMs > this.maxStateAgeMs) {
        throw new Error('capacity state is stale')
      }
      if (!state.writesAllowed) this.rejectWrite(state.retryWhen)
    } catch (error) {
      if (error instanceof ObjectStorageError) throw error
      this.rejectWrite('容量探针恢复并确认系统盘使用率低于 80% 后重试')
    }
  }

  async putImmutable(
    input: Parameters<ObjectStorageProvider['putImmutable']>[0],
  ): ReturnType<ObjectStorageProvider['putImmutable']> {
    await this.assertWritable()
    return this.delegate.putImmutable(input)
  }

  getObject(input: Parameters<ObjectStorageProvider['getObject']>[0]) {
    return this.delegate.getObject(input)
  }

  getMetadata(input: Parameters<ObjectStorageProvider['getMetadata']>[0]) {
    return this.delegate.getMetadata(input)
  }

  presignGet(input: Parameters<ObjectStorageProvider['presignGet']>[0]) {
    return this.delegate.presignGet(input)
  }

  async presignPut(
    input: Parameters<ObjectStorageProvider['presignPut']>[0],
  ): ReturnType<ObjectStorageProvider['presignPut']> {
    await this.assertWritable()
    return this.delegate.presignPut(input)
  }

  deleteIfMatch(input: Parameters<ObjectStorageProvider['deleteIfMatch']>[0]) {
    return this.delegate.deleteIfMatch(input)
  }

  healthCheck() {
    return this.delegate.healthCheck()
  }

  private rejectWrite(retryWhen: string): never {
    throw new ObjectStorageError({
      message: `对象存储已暂停新写入；${retryWhen}`,
      category: 'unavailable',
      retryable: true,
    })
  }
}
