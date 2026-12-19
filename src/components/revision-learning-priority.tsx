import { LearningPriorityDialog } from '@/components/learning-priority-dialog'
import { PriorityLevelText } from '@/components/learning-priority-fields'
import { SuggestionHint } from '@/components/learning-priority-suggestion'
import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/lib/format'
import type { WordPriorityScope } from '@/modules/content/learning-priority/service'
import { differsFromSuggestion } from '@/modules/content/learning-priority/view'
import { wordlistSuggestion } from '@/modules/content/learning-priority/wordlist-reference'

/**
 * Content detail aside: the learning priority of the page's purpose and theme (ADR 0096). It is
 * the same value the Word registry edits and does not change with the Revision being viewed.
 */
export function RevisionLearningPriority({
  wordId,
  lemma,
  scope,
  value,
  canEdit,
}: {
  wordId: string
  lemma: string
  scope: { purposeId: string; purposeName: string; themeId: string; themeName: string }
  /** Null when the Word is in no wordbook of this purpose and theme. */
  value: WordPriorityScope | null
  canEdit: boolean
}) {
  const reference = wordlistSuggestion(lemma)
  const suggestion = reference ? { level: reference.level, basisLabel: reference.basisLabel } : null
  const level = value?.level ?? null
  const differs = differsFromSuggestion(level, suggestion)
  return (
    <section className="space-y-3" aria-labelledby="learning-priority-heading">
      <div className="flex items-center justify-between gap-3">
        <h2 id="learning-priority-heading" className="text-sm font-medium text-muted-foreground">
          学习优先级
        </h2>
        {canEdit && value ? (
          <LearningPriorityDialog
            wordId={wordId}
            lemma={lemma}
            scope={{ ...scope, wordbookNames: value.wordbookNames }}
            current={{ level: value.level, reasonZh: value.reasonZh }}
            suggestion={suggestion}
            trigger={
              <Button variant="ghost" size="sm" aria-label="编辑学习优先级">
                编辑
              </Button>
            }
          />
        ) : null}
      </div>
      <PriorityLevelText level={level} className="text-base" />
      {value && (!level || differs) ? (
        <SuggestionHint suggestion={suggestion} differs={differs} className="flex" />
      ) : null}
      {value?.reasonZh ? (
        <p className="text-sm leading-7 text-muted-foreground">{value.reasonZh}</p>
      ) : null}
      {value?.updatedAt ? (
        <p className="text-xs text-muted-foreground tabular-nums">
          {value.updatedByName} · {formatDateTime(value.updatedAt)}
        </p>
      ) : null}
    </section>
  )
}
