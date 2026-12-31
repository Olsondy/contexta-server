import Link from 'next/link'
import { ImportPreviewSheet } from '@/components/content-transfer/import-preview-sheet'
import {
  ForceImportWord,
  ImportBookCheckbox,
  ImportSelectionForm,
} from '@/components/content-transfer/import-selection'
import { RevisionAudioControl } from '@/components/revision-audio-control'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  importHistoryPath,
  type PreviewSection,
  type PreviewWord,
} from '@/modules/content-transfer/import-contracts'
import type { readImportPreview } from '@/modules/content-transfer/import-service'

const outcomes = {
  inserted: '新增',
  updated: '更新',
  matched: '未变',
  skippedChanged: '已跳过',
} as const
const categories = [
  ['inserted', '新增'],
  ['updated', '更新'],
  ['replaced', '将替换音频'],
  ['filled', '将补齐音频'],
  ['matched', '未变'],
  ['skippedChanged', '已跳过'],
  ['missing', '缺失音频'],
  ['conflict', '冲突'],
] as const
type Category = (typeof categories)[number][0]

const audioLabels = {
  'word.pronunciation.us': '单词美音',
  'word.pronunciation.uk': '单词英音',
  'card.reading': '词卡阅读',
} as Record<string, string>

function matches(word: PreviewWord, category: Category | undefined) {
  if (!category) return true
  if (category === 'replaced' || category === 'filled')
    return word.audio.some((clip) => clip.disposition === category)
  if (category === 'missing') return word.missingAudio
  if (category === 'conflict') return word.issues.length > 0
  return word.outcome === category
}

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
  rawCategory,
  query,
  wordId,
  page,
  completed,
}: {
  id: string
  preview: NonNullable<Awaited<ReturnType<typeof readImportPreview>>>
  rawCategory?: string
  query: string
  wordId?: string
  page: number
  completed: string[]
}) {
  const { book, report, bookNames } = preview
  const category = categories.find(([key]) => key === rawCategory)?.[0]
  const bookCodes = report.wordbookAudio.map(({ wordbookCode }) => wordbookCode ?? '')
  const words =
    book?.words.filter(
      (word) =>
        matches(word, category) &&
        (!query || word.lemma.toLowerCase().includes(query.toLowerCase())),
    ) ?? []
  const detail = book?.words.find((word) => word.id === wordId)
  const href = (code: string, filter?: Category, word?: string, targetPage = 1) => {
    const params = new URLSearchParams({ book: code })
    if (filter) params.set('category', filter)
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
            {report.words.inserted} 个新词 · {report.review.inReview} 个版本将送审 ·{' '}
            {report.audio.replaced} 条音频将替换 · {report.audio.filled} 条音频将补齐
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
                {categories.slice(0, 6).map(([key, label]) => (
                  <TableHead key={key}>{label}</TableHead>
                ))}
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
                    {categories.slice(0, 6).map(([key, label]) => {
                      const count =
                        key === 'filled' || key === 'replaced'
                          ? audio?.[key]
                          : key === 'missing' || key === 'conflict'
                            ? 0
                            : revision?.[key]
                      return (
                        <TableCell key={key}>
                          {count ? (
                            <Link
                              className="tabular-nums underline underline-offset-4"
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
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {report.conflicts.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm text-muted-foreground">
              {[...new Set(report.conflicts)].map((issue) => (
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
          <CardContent className="space-y-4">
            <nav aria-label="按变化筛选词条" className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={category ? 'ghost' : 'outline'}
                render={<Link href={href(book.code)} />}
              >
                全部
              </Button>
              {categories.map(([key, label]) => (
                <Button
                  key={key}
                  size="sm"
                  variant={key === category ? 'outline' : 'ghost'}
                  render={<Link href={href(book.code, key)} />}
                >
                  {label}
                </Button>
              ))}
            </nav>
            <form className="flex flex-wrap gap-2" action={`${importHistoryPath}/${id}`}>
              <input type="hidden" name="book" value={book.code} />
              {category && <input type="hidden" name="category" value={category} />}
              <Input
                type="search"
                name="q"
                defaultValue={query}
                aria-label="查找词条"
                maxLength={120}
                placeholder="查找词条"
                className="w-48"
              />
              <Button type="submit" variant="outline">
                查找
              </Button>
            </form>
            {words.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>词条</TableHead>
                    <TableHead>变化</TableHead>
                    <TableHead className="text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {words.slice((page - 1) * 30, page * 30).map((word) => (
                    <TableRow key={word.id}>
                      <TableCell className="ctxa-type-word font-medium" lang="en">
                        {word.lemma}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        {[
                          word.outcome && outcomes[word.outcome],
                          word.audio.some((clip) => clip.disposition === 'replaced') &&
                            '将替换音频',
                          word.audio.some((clip) => clip.disposition === 'filled') && '将补齐音频',
                          word.missingAudio && '缺失音频',
                          word.issues.length > 0 && '冲突',
                        ]
                          .filter(Boolean)
                          .join(' · ') || '词本成员'}
                        {word.outcome === 'skippedChanged' && !completed.includes(book.code) && (
                          <ForceImportWord code={book.code} id={word.id} lemma={word.lemma} />
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          render={
                            <Link href={href(book.code, category, word.id, page)} scroll={false} />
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
            ) : (
              <p className="text-sm text-muted-foreground">暂无符合条件的词条。</p>
            )}
            {(page > 1 || words.length > page * 30) && (
              <nav aria-label="词条分页" className="flex justify-end gap-2">
                {page > 1 && (
                  <Button
                    variant="outline"
                    render={<Link href={href(book.code, category, undefined, page - 1)} />}
                  >
                    上一页
                  </Button>
                )}
                {words.length > page * 30 && (
                  <Button
                    variant="outline"
                    render={<Link href={href(book.code, category, undefined, page + 1)} />}
                  >
                    下一页
                  </Button>
                )}
              </nav>
            )}
          </CardContent>
        </Card>
      )}
      {detail && (
        <ImportPreviewSheet
          title={detail.lemma}
          comparing={Boolean(detail.previous)}
          closeHref={href(book?.code ?? '', category, undefined, page)}
        >
          {detail.previous ? (
            <div className="grid gap-5 md:grid-cols-2">
              <section className="min-w-0 space-y-3">
                <h3 className="font-medium">目标现有内容</h3>
                <WordSections sections={detail.previous} comparison={detail.source} />
              </section>
              <section className="min-w-0 space-y-3">
                <h3 className="font-medium">包内内容</h3>
                <WordSections sections={detail.source} comparison={detail.previous} />
              </section>
            </div>
          ) : (
            <WordSections sections={detail.source} />
          )}
          {detail.issues.map((issue) => (
            <p className="text-sm text-destructive" key={issue}>
              {issue}
            </p>
          ))}
          {detail.audio
            .filter((clip) => clip.disposition !== 'sourceChanged')
            .map((clip) => {
              const path = `${importHistoryPath}/${id}/audio/${clip.id}`
              const label = audioLabels[clip.slot] ?? `题目语境 · ${clip.slot.split(':').at(-1)}`
              return (
                <section key={clip.id} className="space-y-2">
                  <h3 className="text-sm font-medium">{label}</h3>
                  <div className="grid gap-3 md:grid-cols-2">
                    {clip.previousAssetId && (
                      <div className="space-y-1">
                        <p className="text-xs text-muted-foreground">旧音频</p>
                        <RevisionAudioControl
                          label="试听旧音频"
                          item={{
                            status: 'succeeded',
                            label: `${label}旧音频`,
                            playbackPath: `${path}?version=old`,
                          }}
                        />
                      </div>
                    )}
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">包内音频</p>
                      <RevisionAudioControl
                        label="试听包内音频"
                        item={{
                          status: 'succeeded',
                          label: `${label}包内音频`,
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
