'use client'

import { Sparkles } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { prepareWordbookGenerationAction } from '@/app/dashboard/actions/wordbook-generation'
import { saveAgentHandoffDraft } from '@/components/agent/agent-handoff-draft'
import { BulkConfirmDialog } from '@/components/bulk-selection'
import {
  selectWordbookGeneration,
  type WordbookGenerationPreview,
  type WordbookGenerationWord,
} from '@/modules/content/generation/wordbook-generation-handoff'

export function WordbookGenerationButton({
  wordbookId,
  archived,
  preview,
  selected,
  onOpenChange,
}: {
  wordbookId: string
  archived: boolean
  preview: WordbookGenerationPreview
  selected: Array<WordbookGenerationWord & { eligible: boolean }>
  onOpenChange: (open: boolean) => void
}) {
  const router = useRouter()
  const selection = selectWordbookGeneration(preview, selected, archived)
  return (
    <BulkConfirmDialog
      triggerLabel={selected.length ? `生成内容（${selection.words.length}）` : '生成内容'}
      triggerIcon={<Sparkles aria-hidden="true" data-icon="inline-start" />}
      triggerDisabled={Boolean(selection.disabledReason)}
      title={`为 ${selection.words.length} 个词条生成内容？`}
      description="将词表与词本要求填入内容助手，确认后由你手动发送并制定生成方案。"
      itemsLabel="带入词条"
      items={selection.words.map((word) => ({ id: word.wordId, label: word.lemma }))}
      confirmLabel="带入内容助手"
      confirmVariant="default"
      loadingLabel="正在带入内容助手…"
      onOpenChange={onOpenChange}
      onSuccess={() => {}}
      onConfirm={async () => {
        // Fail before creating a conversation when this tab cannot retain the handoff.
        try {
          const probe = 'contexta:agent-handoff:probe'
          sessionStorage.setItem(probe, '')
          sessionStorage.removeItem(probe)
        } catch {
          return { error: '浏览器无法保存待发送文本，请允许站点存储后重试。' }
        }
        const result = await prepareWordbookGenerationAction({
          wordbookId,
          wordIds: selection.words.map((word) => word.wordId),
        })
        if (result.error !== undefined) return { error: result.error }
        try {
          saveAgentHandoffDraft(
            sessionStorage,
            result.ownerId,
            result.conversationId,
            result.prefill,
          )
        } catch {
          return { error: '未能保存待发送文本，请检查浏览器存储后重试。' }
        }
        router.push(`/dashboard/content-plans?conversationId=${result.conversationId}`)
        return { success: '已带入内容助手，请确认后发送' }
      }}
    >
      {!selected.length ? (
        <p className="text-sm text-muted-foreground">
          词本共有 {preview.unreadyWordIds.length} 个未生成词条，按成员顺序带入前{' '}
          {selection.words.length} 个可生成词条。
          {selection.remaining > 0 ? `其余 ${selection.remaining} 个可在之后继续带入。` : ''}
        </p>
      ) : null}
      {selection.skipped > 0 ? (
        <p className="text-sm text-muted-foreground">
          另有 {selection.skipped} 个词条已有内容、已归档或正在生成中，本次跳过。
        </p>
      ) : null}
    </BulkConfirmDialog>
  )
}
