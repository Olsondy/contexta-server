import type { ReleaseActionState } from '@/app/dashboard/actions/release'
import { Alert, AlertDescription } from '@/components/ui/alert'
import type { ReleaseBaseline } from '@/modules/content/release/contracts'

export type ReleaseRow = {
  id: string
  wordbookId: string
  wordbookName: string
  titleEn: string | null
  coverUrl: string | null
  version: number
  status: 'draft' | 'active' | 'inactive'
  discardedAt: string | null
  readiness: {
    ready: boolean
    expectedActiveReleaseId: string | null
    reasons: string[]
    items: Array<{ wordId: string; revisionId: string; position: number; reasons: string[] }>
    diff: {
      added: string[]
      removed: string[]
      revisionChanged: Array<{ wordId: string; from: string; to: string }>
      orderChanged: Array<{ wordId: string; from: number; to: number }>
    }
    publicCount: number
    labels: Record<string, string>
    revisionNumbers: Record<string, number>
  }
}

/** The four counts publishers compare; planned and approved come from the wordbook baseline. */
export function ReleaseCounts({
  baseline,
  publicCount,
  candidateCount,
}: {
  baseline?: ReleaseBaseline
  publicCount: number
  candidateCount: number
}) {
  const counts = [
    ...(baseline
      ? [
          { label: '计划成员', value: baseline.counts.planned },
          { label: '已批准', value: baseline.counts.approved },
        ]
      : []),
    { label: '当前公开', value: publicCount },
    { label: '本次候选', value: candidateCount },
  ]
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      {counts.map((count) => (
        <div key={count.label}>
          <dt className="text-muted-foreground">{count.label}</dt>
          <dd className="text-lg font-medium tabular-nums">{count.value}</dd>
        </div>
      ))}
    </dl>
  )
}

const readinessLabels: Record<string, string> = {
  release_not_found: '发布版本不存在',
  release_discarded: '草稿已废弃',
  release_revoked: '版本已吊销',
  wordbook_archived: '词本已归档',
  wordbook_title_en_missing: '词本缺少英文标题',
  wordbook_cover_missing: '词本缺少封面',
  wordbook_cover_invalid: '词本封面无效',
  release_empty: '尚未选择词条',
  member_inactive: '词条已移出词本',
  word_archived: '词条已归档',
  revision_not_latest: '内容不是最新版本',
  revision_not_approved: '内容尚未批准',
  review_not_ready: '内容检查未通过',
  mock_content_in_production: '模拟内容不可用于正式发布',
  audio_missing: '缺少待交付音频',
  audio_stale: '音频与当前文本不一致',
  audio_asset_invalid: '音频资产记录不完整',
  audio_object_missing: '对象存储中缺少音频文件',
  audio_object_invalid: '音频文件完整性校验失败',
  audio_storage_unavailable: '音频存储暂时不可用，请稍后重试',
  snapshot_invalid: '发布快照校验失败',
}

export function readinessLabel(reason: string) {
  return readinessLabels[reason] ?? `未识别的检查项（${reason}）`
}

export function ReleaseResult({ state }: { state: ReleaseActionState }) {
  if (!state.error) return null
  return (
    <Alert variant="destructive">
      <AlertDescription>
        <p>{state.error}</p>
        {Object.entries(state.fieldErrors ?? {}).map(([field, errors]) => (
          <p key={field} className="wrap-anywhere">
            {field === 'release' ? '' : `${field}：`}
            {errors.map((error) => readinessLabels[error] ?? error).join('、')}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  )
}

export function ReleaseDiff({
  release,
  wordLabel,
}: {
  release: ReleaseRow
  wordLabel: (id: string) => string
}) {
  const diff = release.readiness.diff
  const version = (revisionId: string) => {
    const number = release.readiness.revisionNumbers[revisionId]
    return number ? `第 ${number} 版` : revisionId
  }
  const groups = [
    { label: '新增', rows: diff.added.map((id) => ({ id, text: wordLabel(id) })) },
    { label: '移除', rows: diff.removed.map((id) => ({ id, text: wordLabel(id) })) },
    {
      label: '内容变化',
      rows: diff.revisionChanged.map((item) => ({
        id: item.wordId,
        text: `${wordLabel(item.wordId)}：${version(item.from)} → ${version(item.to)}`,
      })),
    },
    {
      label: '顺序变化',
      rows: diff.orderChanged.map((item) => ({
        id: item.wordId,
        text: `${wordLabel(item.wordId)}：第 ${item.from} 位 → 第 ${item.to} 位`,
      })),
    },
  ]
  return (
    <div className="space-y-3 text-sm">
      <p>
        当前公开 {release.readiness.publicCount} 个词条 → 此版本 {release.readiness.items.length}{' '}
        个词条
      </p>
      {groups.map((group) => (
        <details key={group.label} open={group.label === '移除' && group.rows.length > 0}>
          <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
            {group.label} {group.rows.length}
          </summary>
          <ul className="mt-2 space-y-1 pl-4">
            {group.rows.length ? (
              group.rows.map((row) => (
                <li key={row.id} className="wrap-anywhere">
                  {row.text}
                </li>
              ))
            ) : (
              <li className="text-muted-foreground">无变更</li>
            )}
          </ul>
        </details>
      ))}
    </div>
  )
}
