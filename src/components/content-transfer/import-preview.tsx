import Link from 'next/link'
import { ImportPreviewSheet } from '@/components/content-transfer/import-preview-sheet'
import { ImportPreviewTabs } from '@/components/content-transfer/import-preview-tabs'
import {
  ForceImportWord,
  ImportBookCheckbox,
  ImportSelectionForm,
} from '@/components/content-transfer/import-selection'
import { FilterChips } from '@/components/filter-form'
import { PaginationBar } from '@/components/pagination-bar'
import { RevisionAudioControl } from '@/components/revision-audio-control'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyTitle } from '@/components/ui/empty'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { importHistoryPath, type PreviewSection } from '@/modules/content-transfer/import-contracts'
import type { readImportPreview } from '@/modules/content-transfer/import-service'
import {
  audioChangeText,
  audioClipLabel,
  conflictText,
  inPreviewTab,
  type PreviewTab,
  previewTabs,
  wordAudioText,
} from '@/modules/content-transfer/preview-words'

const contentLabels = {
  inserted: '新增',
  updated: '更新',
  matched: '不变',
  skippedChanged: '已跳过，线上内容已修改',
} as const
const clipLabels = { replaced: '替换', filled: '新增', unchanged: '不变' } as const
const pageSize = 30
const summaryTabs = [
  ['inserted', '新增', 'inserted'],
  ['updated', '内容更新', 'updated'],
  ['skipped', '已跳过', 'skippedChanged'],
] as const

function WordSections({
  sections,
  comparison,
}: {
  sections: PreviewSection[]
  comparison?: PreviewSection[]
}) {
  if (!sections.length) return <p className="text-sm text-muted-foreground">无可展示的版本内容。</p>
  return (
    <div className="space-y-4">
      {sections.map((section) => {
        const text = section.lines.join('\n')
        const reference = comparison?.find((item) => item.id === section.id)
        return (
          <section key={section.id} className="min-w-0 space-y-2">
            <h4 className="text-sm font-semibold">{section.title}</h4>
            <p
              className={`whitespace-pre-wrap wrap-anywhere text-sm ${comparison && reference?.lines.join('\n') !== text ? 'rounded bg-muted px-2 py-1' : ''}`}
            >
              {text}
            </p>
          </section>
        )
      })}
    </div>
  )
}

export function ImportPreview({
  id,
  preview,
  rawTab,
  query,
  wordId,
  page: requestedPage,
  completed,
}: {
  id: string
  preview: NonNullable<Awaited<ReturnType<typeof readImportPreview>>>
  rawTab?: string
  query: string
  wordId?: string
  page: number
  completed: string[]
}) {
  const { book, report, bookNames } = preview
  const tab = previewTabs.find(([key]) => key === rawTab)?.[0] ?? 'all'
  const bookCodes = report.wordbookAudio.map(({ wordbookCode }) => wordbookCode ?? '')
  const words =
    book?.words.filter(
      (word) =>
        inPreviewTab(word, tab) &&
        (!query || word.lemma.toLowerCase().includes(query.toLowerCase())),
    ) ?? []
  const page = Math.min(requestedPage, Math.max(Math.ceil(words.length / pageSize), 1))
  const detail = book?.words.find((word) => word.id === wordId)
  const href = (code: string, target: PreviewTab = 'all', word?: string, targetPage = 1) => {
    const params = new URLSearchParams({ book: code })
    if (target !== 'all') params.set('tab', target)
    if (word) params.set('word', word)
    if (code === book?.code && query) params.set('q', query)
    if (targetPage > 1) params.set('page', String(targetPage))
    return `${importHistoryPath}/${id}?${params}`
  }
  return (
    <ImportSelectionForm
      packageId={id}
      eligible={bookCodes.filter((code) => !completed.includes(code))}
    >
      <Card>
        <CardHeader>
          <CardTitle>词本变更汇总</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="mb-4 text-sm tabular-nums">
            新增 {report.words.inserted} 个词 · {report.review.inReview} 个版本进入审核 · 音频
            {audioChangeText(report.audio) || '不变'}
          </p>
          {!!report.review.keptDraft.length && (
            <p className="mb-4 text-sm wrap-anywhere text-destructive">
              {report.review.keptDraft.length} 个版本未通过送审检查，所在词本无法导入：
              {report.review.keptDraft.map((entry) => entry.split('：')[0]).join('、')}
            </p>
          )}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <span className="sr-only">选择词本</span>
                </TableHead>
                <TableHead>词本</TableHead>
                {summaryTabs.map(([key, label]) => (
                  <TableHead key={key} className="text-right">
                    {label}
                  </TableHead>
                ))}
                <TableHead className="pl-8">音频更新</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {bookCodes.map((code) => {
                const revision = report.wordbookRevisions.find(
                  (row) => (row.wordbookCode ?? '') === code,
                )
                const audio = report.wordbookAudio.find((row) => (row.wordbookCode ?? '') === code)
                const name =
                  bookNames.find((item) => item.code === code)?.name ?? '未归入词本的词条'
                return (
                  <TableRow key={code} data-state={code === book?.code ? 'selected' : undefined}>
                    <TableCell>
                      <ImportBookCheckbox
                        code={code}
                        name={name}
                        completed={completed.includes(code)}
                      />
                    </TableCell>
                    <TableCell>
                      <Link
                        className="font-medium underline-offset-4 hover:underline"
                        href={href(code)}
                      >
                        {name}
                      </Link>
                    </TableCell>
                    {summaryTabs.map(([key, label, outcome]) => {
                      const count = revision?.[outcome] ?? 0
                      return (
                        <TableCell key={key} className="text-right tabular-nums">
                          {count ? (
                            <Link
                              className="underline underline-offset-4"
                              href={href(code, key)}
                              aria-label={`${name}，${label} ${count}`}
                            >
                              {count}
                            </Link>
                          ) : (
                            <span className="text-muted-foreground">0</span>
                          )}
                        </TableCell>
                      )
                    })}
                    <TableCell className="pl-8 tabular-nums">
                      {audio && (audio.replaced || audio.filled) ? (
                        <Link
                          className="underline underline-offset-4"
                          href={href(code, 'audio')}
                          aria-label={`${name}，音频更新，${audioChangeText(audio)}`}
                        >
                          {audioChangeText(audio)}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">不变</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {report.conflicts.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm text-muted-foreground">
              {[...new Set(report.conflicts.map((issue) => conflictText(issue)))].map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {book && (
        <Card>
          <CardHeader>
            <CardTitle>{book.name}</CardTitle>
          </CardHeader>
          <CardContent>
            <ImportPreviewTabs
              current={tab}
              query={query}
              tabs={previewTabs
                .map(([value, label]) => ({
                  value,
                  label,
                  count: book.words.filter((word) => inPreviewTab(word, value)).length,
                  href: href(book.code, value),
                }))
                .filter(({ value, count }) => count > 0 || value === tab || value === 'all')}
            >
              <FilterChips
                resetHref={`${importHistoryPath}/${id}?${new URLSearchParams({ book: book.code, ...(tab !== 'all' && { tab }) })}`}
                searchParams={{ book: book.code, ...(tab !== 'all' && { tab }), q: query }}
                filters={[{ name: 'q', value: query, label: `词条：${query}` }]}
              />
              {words.length ? (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>词条</TableHead>
                        <TableHead>内容</TableHead>
                        <TableHead>音频</TableHead>
                        <TableHead className="text-right">操作</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {words.slice((page - 1) * pageSize, page * pageSize).map((word) => (
                        <TableRow key={word.id}>
                          <TableCell className="ctxa-type-word font-medium" lang="en">
                            {word.lemma}
                          </TableCell>
                          <TableCell className="space-y-1 whitespace-normal">
                            <p
                              className={
                                word.outcome === 'matched' ? 'text-muted-foreground' : undefined
                              }
                            >
                              {word.outcome ? contentLabels[word.outcome] : '仅加入词本'}
                            </p>
                            {word.issues.map((issue) => (
                              <p key={issue} className="text-destructive">
                                {conflictText(issue, word.lemma)}
                              </p>
                            ))}
                            {word.outcome === 'skippedChanged' &&
                              !completed.includes(book.code) && (
                                <ForceImportWord code={book.code} id={word.id} lemma={word.lemma} />
                              )}
                          </TableCell>
                          <TableCell className="whitespace-normal tabular-nums">
                            {wordAudioText(word)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="outline"
                              render={
                                <Link href={href(book.code, tab, word.id, page)} scroll={false} />
                              }
                            >
                              {word.outcome === 'updated' || word.outcome === 'skippedChanged'
                                ? '对比内容'
                                : '查看词条'}
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  <PaginationBar
                    page={page}
                    pageSize={pageSize}
                    total={words.length}
                    hrefForPage={(target) => href(book.code, tab, undefined, target)}
                    label="词条分页"
                    unit="个词条"
                    scroll={false}
                  />
                </>
              ) : (
                <Empty className="border">
                  <EmptyTitle>没有符合条件的词条</EmptyTitle>
                  <EmptyDescription>换一个分类或搜索词后重试。</EmptyDescription>
                </Empty>
              )}
            </ImportPreviewTabs>
          </CardContent>
        </Card>
      )}
      {detail && (
        <ImportPreviewSheet
          title={detail.lemma}
          comparing={Boolean(detail.previous)}
          closeHref={href(book?.code ?? '', tab, undefined, page)}
        >
          {detail.previous ? (
            <div className="grid gap-5 md:grid-cols-2">
              <section className="min-w-0 space-y-3">
                <h3 className="font-medium">现有内容</h3>
                <WordSections sections={detail.previous} comparison={detail.source} />
              </section>
              <section className="min-w-0 space-y-3">
                <h3 className="font-medium">导入内容</h3>
                <WordSections sections={detail.source} comparison={detail.previous} />
              </section>
            </div>
          ) : (
            <WordSections sections={detail.source} />
          )}
          {detail.issues.map((issue) => (
            <p className="text-sm text-destructive" key={issue}>
              {conflictText(issue, detail.lemma)}
            </p>
          ))}
          {detail.audio
            .flatMap(({ disposition, ...clip }) =>
              disposition === 'sourceChanged' ? [] : [{ ...clip, disposition }],
            )
            .map((clip) => {
              const path = `${importHistoryPath}/${id}/audio/${clip.id}`
              const label = audioClipLabel(clip.slot)
              return (
                <section key={clip.id} className="space-y-2">
                  <h3 className="text-sm font-medium">
                    {label} · {clipLabels[clip.disposition]}
                  </h3>
                  <div className="grid gap-3 md:grid-cols-2">
                    {clip.previousAssetId && (
                      <div className="space-y-1">
                        <p className="text-xs text-muted-foreground">现有音频</p>
                        <RevisionAudioControl
                          label="试听现有音频"
                          item={{
                            status: 'succeeded',
                            label: `${label}现有音频`,
                            playbackPath: `${path}?version=old`,
                          }}
                        />
                      </div>
                    )}
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">导入音频</p>
                      <RevisionAudioControl
                        label="试听导入音频"
                        item={{
                          status: 'succeeded',
                          label: `${label}导入音频`,
                          playbackPath: path,
                        }}
                      />
                    </div>
                  </div>
                </section>
              )
            })}
        </ImportPreviewSheet>
      )}
    </ImportSelectionForm>
  )
}
