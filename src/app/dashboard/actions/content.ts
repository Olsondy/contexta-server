'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { createRequestId } from '@/lib/request-id'
import type { AdminPermissionRequest } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import { NEW_PURPOSE_VALUE } from '@/modules/content/generation/wordbook-purpose-field'
import {
  addWordbookMembers,
  createWordbook,
  setWordbookArchived,
  setWordbookMemberArchived,
  setWordbooksArchived,
  updateWordbook,
} from '@/modules/content/generation/wordbook-service'
import {
  adoptLearningPrioritySuggestions,
  setWordLearningPriority,
  setWordsLearningPriority,
} from '@/modules/content/learning-priority/service'
import type { RevisionSection } from '@/modules/content/revision-section-edit'
import { RevisionTransitionError } from '@/modules/content/revision-state'
import {
  approveWordbookRevisions,
  approveWordRevision,
  approveWordRevisions,
  archiveWords,
  type ContentActor,
  ContentServiceError,
  createManualWordRevision,
  createNextWordRevision,
  createWord,
  returnWordRevision,
  returnWordRevisions,
  setWordArchived,
  submitWordbookRevisions,
  submitWordRevision,
  submitWordRevisions,
  updateDraftRevisionContent,
  updateDraftRevisionSection,
  updateWord,
} from '@/modules/content/service'
import { SystemParameterError } from '@/modules/system-parameters/service'
import { WordbookEntitlementError } from '@/modules/wordbook-entitlements/domain'

export type ContentActionState = {
  error?: string
  fieldErrors?: Record<string, string[]>
  success?: string
  runId?: string
  jobId?: string
}

function toActionState(error: unknown): ContentActionState {
  if (error instanceof ContentServiceError) {
    return { error: error.message, fieldErrors: error.fieldErrors }
  }
  if (error instanceof RevisionTransitionError) {
    return { error: error.message }
  }
  return { error: '操作暂时不可用，请稍后再试。' }
}

async function contentActor(
  permissions: AdminPermissionRequest,
): Promise<ContentActor & { displayName: string }> {
  const session = await requireAdminPermission(permissions)
  return {
    adminUserId: session.user.id,
    role: session.user.role,
    displayName: session.user.name,
    requestId: createRequestId(),
  }
}

function formString(formData: FormData, key: string): string {
  const value = formData.get(key)
  return typeof value === 'string' ? value : ''
}

function formStringArray(formData: FormData, key: string): string[] {
  return formData.getAll(key).filter((value): value is string => typeof value === 'string')
}

// ---------------------------------------------------------------------------
// 词本与成员
// ---------------------------------------------------------------------------

function parseWordbookForm(formData: FormData) {
  const metadata = {
    name: formString(formData, 'name'),
    titleEn: formString(formData, 'titleEn'),
    description: formString(formData, 'description'),
  }
  const purposeId = formString(formData, 'purposeId')
  const themeId = formString(formData, 'themeId')
  return purposeId === NEW_PURPOSE_VALUE
    ? { ...metadata, themeId, newPurposeName: formString(formData, 'newPurposeName') }
    : { ...metadata, themeId, purposeId }
}

export async function createWordbookAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['create'] })
  try {
    await createWordbook(parseWordbookForm(formData), actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath('/dashboard/wordbooks')
  return { success: '词本已创建' }
}

export async function updateWordbookAction(
  wordbookId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    const accessTier = formData.get('accessTier')
    if (formData.has('tierId') && accessTier !== 'free' && accessTier !== 'paid')
      throw new SystemParameterError('请同时指定词本访问等级')
    await updateWordbook(
      wordbookId,
      {
        name: formString(formData, 'name'),
        titleEn: formString(formData, 'titleEn'),
        description: formString(formData, 'description'),
        ...(formData.has('coverPresetKey')
          ? {
              coverPresetKey: formString(formData, 'coverPresetKey'),
              expectedCoverPresetKey: formString(formData, 'expectedCoverPresetKey'),
            }
          : {}),
      },
      actor,
      accessTier === 'free' || accessTier === 'paid'
        ? {
            tier: accessTier,
            pricing: formData.has('tierId')
              ? {
                  tierId:
                    formString(formData, 'tierId') === 'none'
                      ? null
                      : formString(formData, 'tierId') || null,
                  revision:
                    formString(formData, 'storeRevision') === ''
                      ? null
                      : Number(formString(formData, 'storeRevision')),
                }
              : undefined,
          }
        : undefined,
    )
  } catch (error) {
    if (error instanceof WordbookEntitlementError || error instanceof SystemParameterError) {
      return { error: error.message }
    }
    return toActionState(error)
  }
  revalidatePath('/dashboard/wordbooks')
  revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
  return { success: '词本信息已更新' }
}

export async function setWordbookArchivedAction(
  wordbookId: string,
  archived: boolean,
  _previousState: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    await setWordbookArchived(wordbookId, archived, actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath('/dashboard/wordbooks')
  revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
  return { success: archived ? '词本已归档' : '词本已恢复' }
}

/** Bulk archive or restore from the wordbook list; nothing is written unless all can change. */
export async function setWordbooksArchivedAction(
  archived: boolean,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  const wordbookIds = formStringArray(formData, 'wordbookIds')
  try {
    const { changedCount } = await setWordbooksArchived(wordbookIds, archived, actor)
    revalidatePath('/dashboard/wordbooks')
    for (const wordbookId of wordbookIds) revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return { success: archived ? `已归档 ${changedCount} 本词本` : `已恢复 ${changedCount} 本词本` }
  } catch (error) {
    return toActionState(error)
  }
}

export async function addWordbookMembersAction(
  wordbookId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    const result = await addWordbookMembers(
      wordbookId,
      { wordIds: formStringArray(formData, 'wordIds') },
      actor,
    )
    revalidatePath('/dashboard/wordbooks')
    revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    const added = result.createdMembershipIds.length + result.restoredMembershipIds.length
    return { success: added > 0 ? `已加入 ${added} 个词条` : '所选词条已在这个词本中' }
  } catch (error) {
    return toActionState(error)
  }
}

export async function addSelectedWordsToWordbookAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  const wordbookId = formString(formData, 'wordbookId')
  try {
    if (!wordbookId) {
      throw new ContentServiceError('请选择目标词本', 'VALIDATION_FAILED', {
        wordbookId: ['请选择目标词本'],
      })
    }
    const result = await addWordbookMembers(
      wordbookId,
      { wordIds: formStringArray(formData, 'wordIds') },
      actor,
    )
    revalidatePath('/dashboard/words')
    revalidatePath('/dashboard/wordbooks')
    revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    const created = result.createdMembershipIds.length + result.restoredMembershipIds.length
    const reused = result.reusedMembershipIds.length
    return {
      success:
        created > 0
          ? `已将 ${created} 个词条加入词本${reused > 0 ? `，${reused} 个已存在` : ''}`
          : '所选词条已在这个词本中',
    }
  } catch (error) {
    return toActionState(error)
  }
}

export async function setWordbookMemberArchivedAction(
  wordbookId: string,
  membershipId: string,
  archived: boolean,
  _previousState: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    await setWordbookMemberArchived(wordbookId, membershipId, archived, actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath('/dashboard/wordbooks')
  revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
  return { success: archived ? '词条已从词本移除' : '词条已恢复到词本' }
}

export async function submitWordbookRevisionsAction(
  wordbookId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['submit_review'] })
  try {
    const result = await submitWordbookRevisions(
      { wordbookId, revisionIds: formStringArray(formData, 'revisionIds') },
      actor,
    )
    revalidatePath('/dashboard/words')
    revalidatePath('/dashboard/review')
    revalidatePath('/dashboard/wordbooks')
    revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return { success: `已提交 ${result.submittedCount} 个内容版本审核` }
  } catch (error) {
    return toActionState(error)
  }
}

/** Approves selected members from the wordbook detail page; drafts are submitted on the way. */
export async function approveWordbookRevisionsAction(
  wordbookId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['approve'] })
  try {
    const result = await approveWordbookRevisions(
      { wordbookId, revisionIds: formStringArray(formData, 'revisionIds') },
      actor,
    )
    revalidatePath('/dashboard/words')
    revalidatePath('/dashboard/review')
    revalidatePath('/dashboard/wordbooks')
    revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return { success: `已批准 ${result.approvedCount} 个内容版本` }
  } catch (error) {
    return toActionState(error)
  }
}

/** Bulk submission from the word list; the revisions need not belong to any wordbook. */
export async function submitWordRevisionsAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['submit_review'] })
  try {
    const result = await submitWordRevisions(
      { revisionIds: formStringArray(formData, 'revisionIds') },
      actor,
    )
    revalidatePath('/dashboard/words')
    revalidatePath('/dashboard/wordbooks')
    return { success: `已提交 ${result.submittedCount} 个内容版本审核，可在“审核队列”中查看` }
  } catch (error) {
    return toActionState(error)
  }
}

// ---------------------------------------------------------------------------
// 内容来源
// ---------------------------------------------------------------------------

function parseWordForm(formData: FormData) {
  return {
    lemma: formString(formData, 'lemma'),
  }
}

export async function createWordAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['create'] })
  try {
    await createWord(parseWordForm(formData), actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath('/dashboard/words')
  revalidatePath('/dashboard/word-library')
  return { success: '词条已创建' }
}

export async function updateWordAction(
  wordId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    await updateWord(wordId, parseWordForm(formData), actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath('/dashboard/words')
  revalidatePath('/dashboard/word-library')
  revalidatePath(`/dashboard/words/${wordId}`)
  return { success: '词条已更新' }
}

export async function archiveWordsAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  const wordIds = formData.getAll('wordIds')
  let archivedCount: number
  try {
    const result = await archiveWords(wordIds, actor)
    archivedCount = result.archivedCount
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath('/dashboard/words')
  revalidatePath('/dashboard/word-library')
  const selectedIds = new Set(
    wordIds.filter((id): id is string => typeof id === 'string').map((id) => id.toLowerCase()),
  )
  for (const wordId of selectedIds) revalidatePath(`/dashboard/words/${wordId}`)
  return { success: `已归档 ${archivedCount} 个词条` }
}

export async function setWordArchivedAction(
  wordId: string,
  archived: boolean,
  _previousState: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    await setWordArchived(wordId, archived, actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath('/dashboard/words')
  revalidatePath('/dashboard/word-library')
  revalidatePath(`/dashboard/words/${wordId}`)
  return { success: archived ? '词条已归档' : '词条已恢复' }
}

// ---------------------------------------------------------------------------
// 学习优先级（ADR 0096）
// ---------------------------------------------------------------------------

export async function setWordLearningPriorityAction(
  wordId: string,
  purposeId: string,
  themeId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  const level = formString(formData, 'level') || 'none'
  try {
    const result = await setWordLearningPriority(
      { wordId, purposeId, themeId, level, reasonZh: formString(formData, 'reasonZh') },
      actor,
    )
    revalidatePath('/dashboard/word-library')
    if (!result.changed) return { success: '学习优先级没有变化' }
    return { success: level === 'none' ? '已清除学习优先级' : '学习优先级已保存' }
  } catch (error) {
    return toActionState(error)
  }
}

export async function setWordsLearningPriorityAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    const result = await setWordsLearningPriority(
      {
        wordIds: formStringArray(formData, 'wordIds'),
        purposeId: formString(formData, 'purposeId'),
        themeId: formString(formData, 'themeId'),
        level: formString(formData, 'level') || 'none',
        reasonZh: formString(formData, 'reasonZh'),
      },
      actor,
    )
    revalidatePath('/dashboard/word-library')
    const skipped = result.skippedArchivedCount + result.skippedOutsideScopeCount
    return {
      success: `已更新 ${result.changedCount} 个词条的学习优先级${skipped ? `，跳过 ${skipped} 个` : ''}`,
    }
  } catch (error) {
    const state = toActionState(error)
    // The bulk dialog shows one message, so surface the field problem itself.
    const fieldMessage = Object.values(state.fieldErrors ?? {})[0]?.[0]
    return fieldMessage ? { error: fieldMessage } : state
  }
}

/**
 * Adopts word-list suggestions. `mode` and the fields it needs come from hidden inputs: chosen
 * Words in one scope, one Word's unset scopes, or the registry's current filter result.
 */
export async function adoptLearningPrioritySuggestionsAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  const mode = formString(formData, 'mode')
  const optional = (name: string) => formString(formData, name) || null
  const input =
    mode === 'scope-words'
      ? {
          mode,
          wordIds: formStringArray(formData, 'wordIds'),
          purposeId: formString(formData, 'purposeId'),
          themeId: formString(formData, 'themeId'),
        }
      : mode === 'word-unset'
        ? { mode, wordId: formString(formData, 'wordId') }
        : {
            mode,
            query: formString(formData, 'q'),
            archived: formString(formData, 'archived') || 'active',
            purposeId: optional('purpose'),
            themeId: optional('theme'),
            priority: formString(formData, 'priority') || 'all',
            createdFrom: optional('from'),
            createdTo: optional('to'),
          }
  try {
    const result = await adoptLearningPrioritySuggestions(input, actor)
    revalidatePath('/dashboard/word-library')
    if (!result.changedCount) return { success: '学习优先级没有变化' }
    return {
      success:
        mode === 'scope-words' && result.wordCount === 1
          ? '已采用建议'
          : `已按建议更新 ${result.changedCount} 处学习优先级`,
    }
  } catch (error) {
    const state = toActionState(error)
    const fieldMessage = Object.values(state.fieldErrors ?? {})[0]?.[0]
    return fieldMessage ? { error: fieldMessage } : state
  }
}

// ---------------------------------------------------------------------------
// 内容版本流转
// ---------------------------------------------------------------------------

export async function createManualWordRevisionAction(
  wordId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['create'] })
  let revisionId: string
  try {
    const content = JSON.parse(formString(formData, 'content'))
    const result = await createManualWordRevision(
      wordId,
      {
        themeId: formString(formData, 'themeId'),
        purposeId: formString(formData, 'purposeId'),
        modules: content.modules,
      },
      actor,
    )
    revisionId = result.revisionId
  } catch (error) {
    if (error instanceof SyntaxError) return { error: '内容格式不正确，请检查后重试。' }
    return toActionState(error)
  }
  revalidatePath('/dashboard/words')
  revalidatePath(`/dashboard/words/${wordId}`)
  redirect(`/dashboard/words/${wordId}?revision=${revisionId}`)
}

export async function createWordRevisionAction(
  wordId: string,
  sourceRevisionId: string,
  _previousState: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['create'] })
  try {
    await createNextWordRevision(wordId, actor, sourceRevisionId)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath(`/dashboard/words/${wordId}`)
  return { success: '已创建新的内容草稿' }
}

export async function submitWordRevisionAction(
  revisionId: string,
  wordId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['submit_review'] })
  try {
    await submitWordRevision(revisionId, formString(formData, 'note'), actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath(`/dashboard/words/${wordId}`)
  revalidatePath('/dashboard/review')
  return { success: '已提交审核' }
}

export async function updateDraftRevisionContentAction(
  wordId: string,
  revisionId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  const raw = formString(formData, 'content')
  try {
    const value = JSON.parse(raw) as unknown
    await updateDraftRevisionContent(revisionId, value, actor)
    revalidatePath(`/dashboard/words/${wordId}`)
    revalidatePath(`/dashboard/questions/${wordId}`)
    return { success: '内容草稿已更新并重新校验' }
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { error: '内容不是有效的 JSON', fieldErrors: { content: ['请检查 JSON 格式'] } }
    }
    return toActionState(error)
  }
}

export async function updateDraftRevisionSectionAction(
  wordId: string,
  revisionId: string,
  section: RevisionSection,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['update'] })
  try {
    const fields: Record<string, string> = {}
    for (const [key, value] of formData.entries()) {
      if (!key.startsWith('field.')) continue
      if (typeof value !== 'string' || Object.hasOwn(fields, key.slice(6))) {
        return { error: '编辑表单无效，请刷新后重试' }
      }
      fields[key.slice(6)] = value
    }
    await updateDraftRevisionSection(
      revisionId,
      {
        wordId,
        section,
        fields,
        expectedContentHash: formString(formData, 'contentHash'),
      },
      actor,
    )
    revalidatePath(`/dashboard/words/${wordId}`)
    revalidatePath(`/dashboard/questions/${wordId}`)
    revalidatePath('/dashboard/words')
    return { success: '内容已保存' }
  } catch (error) {
    return toActionState(error)
  }
}

export async function approveWordRevisionAction(
  revisionId: string,
  wordId: string,
  _previousState: ContentActionState,
  _formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['approve'] })
  try {
    await approveWordRevision(revisionId, actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath(`/dashboard/words/${wordId}`)
  revalidatePath('/dashboard/review')
  return { success: '内容版本已审核通过' }
}

export async function approveWordRevisionsAction(
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['approve'] })
  try {
    const result = await approveWordRevisions(
      { revisionIds: formStringArray(formData, 'revisionIds') },
      actor,
    )
    revalidatePath('/dashboard/words')
    revalidatePath('/dashboard/review')
    revalidatePath('/dashboard/releases')
    revalidatePath('/dashboard/wordbooks')
    return { success: `已批准 ${result.approvedCount} 个内容版本` }
  } catch (error) {
    return toActionState(error)
  }
}

export async function returnWordRevisionAction(
  revisionId: string,
  wordId: string,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['approve'] })
  try {
    await returnWordRevision(revisionId, formString(formData, 'note'), actor)
  } catch (error) {
    return toActionState(error)
  }
  revalidatePath(`/dashboard/words/${wordId}`)
  revalidatePath('/dashboard/review')
  return { success: '内容版本已退回草稿' }
}

/**
 * Returns the selected in-review revisions to draft with one reason, from the review queue or, with a
 * wordbook, from its member table. Versions no longer in review are skipped and counted.
 */
export async function returnWordRevisionsAction(
  wordbookId: string | null,
  _previousState: ContentActionState,
  formData: FormData,
): Promise<ContentActionState> {
  const actor = await contentActor({ content: ['approve'] })
  try {
    const result = await returnWordRevisions(
      {
        ...(wordbookId ? { wordbookId } : {}),
        revisionIds: formStringArray(formData, 'revisionIds'),
        note: formString(formData, 'note'),
      },
      actor,
    )
    revalidatePath('/dashboard/words')
    revalidatePath('/dashboard/review')
    revalidatePath('/dashboard/wordbooks')
    if (wordbookId) revalidatePath(`/dashboard/wordbooks/${wordbookId}`)
    return {
      success: `已退回 ${result.returnedCount} 个内容版本${
        result.skippedCount > 0 ? `，${result.skippedCount} 个不在审核中已跳过` : ''
      }`,
    }
  } catch (error) {
    return toActionState(error)
  }
}
