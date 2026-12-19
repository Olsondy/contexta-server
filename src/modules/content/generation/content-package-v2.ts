import { z } from 'zod'
import {
  contentModuleHash,
  contentModuleSchema,
} from '@/modules/content/generation/content-modules/registry'
import {
  getContentStandard,
  validateContentStandard,
} from '@/modules/content/generation/content-standards/registry'

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/i)

export const contentPackageV2Schema = z
  .strictObject({
    schemaVersion: z.literal('content-package.v2'),
    contentStandardRef: z.strictObject({
      standardKey: z.string().trim().min(1).max(120),
      standardVersion: z.string().trim().min(1).max(120),
    }),
    modules: z.array(contentModuleSchema).min(1).max(100),
    generationMetadata: z.strictObject({
      generationRunId: z.uuid().optional(),
      providerCallIds: z.array(z.uuid()),
      inputHash: sha256Schema,
      workflowVersion: z.string().trim().min(1).max(120),
      nodes: z.array(
        z.strictObject({
          nodeKey: z.string().trim().min(1).max(120),
          status: z.literal('passed'),
          repairCount: z.number().int().nonnegative().max(1),
          providerCallIds: z.array(z.uuid()),
        }),
      ),
      totalInputTokens: z.number().int().nonnegative().nullable(),
      totalOutputTokens: z.number().int().nonnegative().nullable(),
      totalCacheTokens: z.number().int().nonnegative().nullable(),
      totalCostMicros: z.number().int().nonnegative().nullable(),
      totalLatencyMs: z.number().int().nonnegative(),
    }),
  })
  .superRefine((contentPackage, context) => {
    const moduleKeys = new Set<string>()
    const positions = new Set<number>()
    for (const [index, module] of contentPackage.modules.entries()) {
      if (moduleKeys.has(module.moduleKey)) {
        context.addIssue({
          code: 'custom',
          path: ['modules', index, 'moduleKey'],
          message: 'Package 内模块业务键必须唯一',
        })
      }
      moduleKeys.add(module.moduleKey)
      if (positions.has(module.position)) {
        context.addIssue({
          code: 'custom',
          path: ['modules', index, 'position'],
          message: 'Package 内模块位置必须唯一',
        })
      }
      positions.add(module.position)
      if (module.contentHash !== contentModuleHash(module)) {
        context.addIssue({
          code: 'custom',
          path: ['modules', index, 'contentHash'],
          message: '模块 hash 与规范化内容不一致',
        })
      }
    }

    let standard: ReturnType<typeof getContentStandard>
    try {
      standard = getContentStandard(contentPackage.contentStandardRef.standardVersion)
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['contentStandardRef', 'standardVersion'],
        message: '内容标准未在代码注册表中登记',
      })
      return
    }
    if (standard.manifest.standardKey !== contentPackage.contentStandardRef.standardKey) {
      context.addIssue({
        code: 'custom',
        path: ['contentStandardRef', 'standardKey'],
        message: '内容标准名称与版本注册事实不一致',
      })
    }
    const standardResult = validateContentStandard(
      contentPackage.contentStandardRef.standardVersion,
      contentPackage.modules,
    )
    if (!standardResult.success) {
      for (const issue of standardResult.issues) {
        context.addIssue({
          code: 'custom',
          path: ['modules'],
          message: `${issue.code} ${issue.path}: ${issue.messageZh}`,
        })
      }
    }
  })

export type ContentPackageV2 = z.infer<typeof contentPackageV2Schema>
