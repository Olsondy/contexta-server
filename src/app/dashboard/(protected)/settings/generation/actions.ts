'use server'

import { revalidatePath } from 'next/cache'
import { unstable_rethrow } from 'next/navigation'
import { createRequestId } from '@/lib/request-id'
import { requireAdminPermission } from '@/modules/auth/service'
import {
  activateGovernanceVersion,
  archiveProvider,
  checkDraftProviderConnection,
  checkProviderConnection,
  checkProviderProtocols,
  createModelService,
  createModelVersion,
  createPriceCatalogVersion,
  createProviderVersion,
  discoverProviderModels,
  removeProviderModel,
  runGovernanceFixedEvaluation,
  testProviderModels,
  updateModelService,
  updateProviderAvailability,
  updateProviderModelThinking,
  validateGovernanceVersion,
} from '@/modules/content/generation/governance-service'
import type { ContentActor } from '@/modules/content/service'
import { ContentServiceError } from '@/modules/content/service'

export type GovernanceActionState = {
  success?: string
  error?: string
  fieldErrors?: Record<string, string[]>
  id?: string
}

export type ModelDiscoveryActionState = GovernanceActionState & {
  models?: Awaited<ReturnType<typeof discoverProviderModels>>['models']
}

export type ModelTestActionState = GovernanceActionState & {
  results?: Awaited<ReturnType<typeof testProviderModels>>['results']
}

export async function testProviderModelsAction(input: unknown): Promise<ModelTestActionState> {
  try {
    return await testProviderModels(input, await actor())
  } catch (error) {
    return resultError(error)
  }
}

export type ProtocolCheckActionState = GovernanceActionState & {
  results?: Awaited<ReturnType<typeof checkProviderProtocols>>['results']
}

export async function checkProviderProtocolsAction(
  input: unknown,
): Promise<ProtocolCheckActionState> {
  try {
    return await checkProviderProtocols(input, await actor())
  } catch (error) {
    return resultError(error)
  }
}

export type DraftConnectionActionState = Awaited<ReturnType<typeof checkDraftProviderConnection>>

export async function checkDraftProviderConnectionAction(
  input: unknown,
): Promise<DraftConnectionActionState> {
  try {
    return await checkDraftProviderConnection(input, await actor())
  } catch (error) {
    return { status: 'failed', latencyMs: 0, errorMessage: resultError(error).error, modelIds: [] }
  }
}

async function actor(): Promise<ContentActor> {
  const session = await requireAdminPermission({ generationConfig: ['write'] })
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    requestId: createRequestId(),
  }
}

function resultError(error: unknown): GovernanceActionState {
  unstable_rethrow(error)
  if (error instanceof ContentServiceError) {
    return { error: error.message, fieldErrors: error.fieldErrors }
  }
  return { error: '操作暂时不可用，请刷新后重试。' }
}

function refreshGenerationSettings() {
  revalidatePath('/dashboard/settings/generation')
}

async function mutation(
  operation: (actorValue: ContentActor) => Promise<{ id?: string } | undefined>,
  success: string,
): Promise<GovernanceActionState> {
  try {
    const value = await operation(await actor())
    refreshGenerationSettings()
    return { success, id: value?.id }
  } catch (error) {
    return resultError(error)
  }
}

export async function createProviderVersionAction(input: unknown) {
  return mutation((value) => createProviderVersion(input, value), 'Provider 目录草稿已创建')
}

export async function createModelServiceAction(input: unknown) {
  return mutation((value) => createModelService(input, value), '模型供应商与开放模型已保存')
}

export async function removeProviderModelAction(input: unknown) {
  return mutation((value) => removeProviderModel(input, value), '模型已删除，已创建任务不受影响')
}

export async function updateProviderModelThinkingAction(input: unknown) {
  return mutation(
    (value) => updateProviderModelThinking(input, value),
    '思考模式已更新，已创建任务不受影响',
  )
}

export async function updateModelServiceAction(input: unknown) {
  return mutation(
    (value) => updateModelService(input, value),
    '模型供应商已保存，已创建任务不受影响',
  )
}

export async function updateProviderAvailabilityAction(input: unknown) {
  try {
    const result = await updateProviderAvailability(input, await actor())
    refreshGenerationSettings()
    return {
      success:
        result.status === 'active'
          ? '模型供应商已启用，可供新任务选择'
          : '模型供应商已停用，已创建任务不受影响',
      id: result.id,
    }
  } catch (error) {
    return resultError(error)
  }
}

export async function archiveProviderAction(input: unknown) {
  return mutation((value) => archiveProvider(input, value), '模型供应商已删除')
}

export async function discoverProviderModelsAction(
  input: unknown,
): Promise<ModelDiscoveryActionState> {
  try {
    const result = await discoverProviderModels(input, await actor())
    return { success: `已获取 ${result.models.length} 个模型`, models: result.models }
  } catch (error) {
    return resultError(error)
  }
}

export async function createModelVersionAction(input: unknown) {
  return mutation((value) => createModelVersion(input, value), '模型目录草稿已创建')
}

export async function createPriceCatalogVersionAction(input: unknown) {
  return mutation((value) => createPriceCatalogVersion(input, value), '价格目录草稿已创建')
}

export async function validateGovernanceVersionAction(input: unknown) {
  try {
    const result = await validateGovernanceVersion(input, await actor())
    refreshGenerationSettings()
    return {
      success:
        result.status === 'passed'
          ? '当前版本校验通过'
          : `校验未通过：${result.issues.length} 个阻断项`,
    }
  } catch (error) {
    return resultError(error)
  }
}

export async function evaluateGovernanceVersionAction(input: unknown) {
  try {
    const result = await runGovernanceFixedEvaluation(input, await actor())
    refreshGenerationSettings()
    return {
      success:
        result.status === 'passed'
          ? '固定配置评测通过'
          : `固定配置评测未通过：${result.failures.length} 个阻断项`,
    }
  } catch (error) {
    return resultError(error)
  }
}

export async function activateGovernanceVersionAction(input: unknown) {
  try {
    const result = await activateGovernanceVersion(input, await actor())
    refreshGenerationSettings()
    return {
      success: result.action === 'rollback' ? '历史版本已重新激活' : '版本已激活',
      id: result.id,
    }
  } catch (error) {
    return resultError(error)
  }
}

export async function checkProviderConnectionAction(input: unknown) {
  try {
    const result = await checkProviderConnection(input, await actor())
    refreshGenerationSettings()
    return result.status === 'passed'
      ? { success: `连接检查通过 · ${result.latencyMs ?? 0}ms`, id: result.id }
      : { error: result.errorMessage ?? '连接检查未通过', id: result.id }
  } catch (error) {
    return resultError(error)
  }
}
