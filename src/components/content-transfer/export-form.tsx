'use client'

import { Download, Search, Send, TriangleAlert } from 'lucide-react'
import Link from 'next/link'
import { useActionState, useRef, useState, useTransition } from 'react'
import {
  estimateContentExportAction,
  startContentExportAction,
} from '@/app/dashboard/actions/content-transfer'
import { CheckboxFieldGroup } from '@/components/checkbox-field-group'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ttsContentSlotLabels } from '@/modules/content/generation/tts-capabilities'
import {
  type ExportBookOption,
  type ExportEstimate,
  type ExportSelection,
  exportBooksLabel,
  exportBookWordCount,
  exportLimitIssue,
  exportNameLimit,
  exportSlots,
  exportStatuses,
  formatExportSize,
} from '@/modules/content-transfer/contracts'

import { exportPushSettingsPath } from '@/modules/content-transfer/push-contracts'

const statusLabels = { approved: '已批准', in_review: '待审核', draft: '草稿' }

function toggle<T>(items: T[], value: T, checked: boolean): T[] {
  return checked ? [...items, value] : items.filter((item) => item !== value)
}

export function ContentExportForm({
  books,
  initial,
  initialEstimate,
  targets,
  pushReady,
}: {
  books: ExportBookOption[]
  initial: ExportSelection
  initialEstimate: ExportEstimate | null
  targets: { id: string; name: string }[]
  pushReady: boolean
}) {
  const [target, setTarget] = useState('')
  const [{ name: initialName = '', ...initialSelection }] = useState(initial)
  const [name, setName] = useState(initialName)
  const [selection, setSelection] = useState<ExportSelection>(initialSelection)
  const [estimate, setEstimate] = useState(initialEstimate)
  const [estimateError, setEstimateError] = useState('')
  const [query, setQuery] = useState('')
  const [estimating, transition] = useTransition()
  const request = useRef(0)
  const [state, submit, submitting] = useActionState(startContentExportAction, {})
  const limitIssue = estimate && exportLimitIssue(estimate.indexBytes)
  const visible = books.filter((book) =>
    [book.name, book.purpose, book.theme].some((value) =>
      value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    ),
  )

  function change(next: ExportSelection) {
    const id = ++request.current
    setSelection(next)
    setEstimateError('')
    setEstimate(null)
    if (!next.wordbookIds.length || !next.statuses.length) return
    transition(async () => {
      try {
        const result = await estimateContentExportAction(next)
        if (request.current !== id) return
        if ('error' in result) setEstimateError(result.error)
        else setEstimate(result.estimate)
      } catch {
        if (request.current === id) setEstimateError('暂时无法预估内容包，请重试。')
      }
    })
  }

  return (
    <form
      action={submit}
      className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]"
    >
      <Card>
        <CardHeader className="border-b">
          <CardTitle>
            选择词本（已选 {selection.wordbookIds.length} / {books.length}）
          </CardTitle>
          <CardAction className="flex flex-wrap gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!visible.length}
              onClick={() =>
                change({
                  ...selection,
                  wordbookIds: [
                    ...new Set([...selection.wordbookIds, ...visible.map((book) => book.id)]),
                  ],
                })
              }
            >
              全选
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!selection.wordbookIds.length}
              onClick={() => change({ ...selection, wordbookIds: [] })}
            >
              清空
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          <InputGroup>
            <InputGroupAddon align="inline-start">
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault()
              }}
              aria-label="搜索词本、用途或主题"
              placeholder="搜索词本、用途或主题"
            />
          </InputGroup>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <span className="sr-only">选择</span>
                </TableHead>
                <TableHead>词本</TableHead>
                <TableHead>用途 · 主题</TableHead>
                <TableHead className="text-right">词数</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((book) => (
                <TableRow
                  key={book.id}
                  data-state={selection.wordbookIds.includes(book.id) ? 'selected' : undefined}
                >
                  <TableCell>
                    <Checkbox
                      aria-label={`选择${book.name}`}
                      checked={selection.wordbookIds.includes(book.id)}
                      onCheckedChange={(checked) =>
                        change({
                          ...selection,
                          wordbookIds: toggle(selection.wordbookIds, book.id, checked),
                        })
                      }
                    />
                  </TableCell>
                  <TableCell className="font-medium">{book.name}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {book.purpose} · {book.theme}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {exportBookWordCount(book, selection.statuses)} 词
                  </TableCell>
                </TableRow>
              ))}
              {!visible.length && (
                <TableRow>
                  <TableCell colSpan={4} className="text-muted-foreground">
                    没有符合条件的词本
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="flex min-w-0 flex-col gap-4">
        <ChoiceCard title="审核状态">
          <CheckboxFieldGroup
            cards
            name="statuses"
            legend="审核状态"
            options={exportStatuses.map((value) => ({ value, label: statusLabels[value] }))}
            values={selection.statuses}
            onChange={(value, checked) =>
              change({ ...selection, statuses: toggle(selection.statuses, value, checked) })
            }
          />
        </ChoiceCard>
        <ChoiceCard
          title="音频种类"
          actions={
            <div className="flex flex-wrap gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => change({ ...selection, audioSlots: [...exportSlots] })}
              >
                全选
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => change({ ...selection, audioSlots: [] })}
              >
                仅文本
              </Button>
            </div>
          }
        >
          <CheckboxFieldGroup
            cards
            name="audioSlots"
            legend="音频种类"
            options={exportSlots.map((value) => ({ value, label: ttsContentSlotLabels[value] }))}
            values={selection.audioSlots}
            onChange={(value, checked) =>
              change({ ...selection, audioSlots: toggle(selection.audioSlots, value, checked) })
            }
          />
        </ChoiceCard>
        <Card>
          <CardHeader className="border-b">
            <CardTitle>送到哪里</CardTitle>
            <CardAction>
              <Button size="sm" variant="ghost" render={<Link href={exportPushSettingsPath} />}>
                推送设置
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Field>
              <FieldLabel htmlFor="export-name">名称（选填）</FieldLabel>
              <Input
                id="export-name"
                name="name"
                value={name}
                maxLength={exportNameLimit}
                autoComplete="off"
                placeholder={exportBooksLabel(
                  selection.wordbookIds.flatMap(
                    (id) => books.find((book) => book.id === id)?.name ?? [],
                  ),
                )}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Select
              name="targetId"
              value={target}
              onValueChange={(value) => setTarget(value ?? '')}
              items={[
                { value: '', label: '下载文件' },
                ...targets.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            >
              <SelectTrigger aria-label="送出目标">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">下载文件</SelectItem>
                {targets.map(({ id, name }) => (
                  <SelectItem key={id} value={id} disabled={!pushReady}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <dl
              aria-live="polite"
              className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-sm tabular-nums"
            >
              <dt className="text-muted-foreground">已选词本</dt>
              <dd className="text-right">{selection.wordbookIds.length} 本</dd>
              <dt className="text-muted-foreground">预计词数</dt>
              <dd className="text-right">
                {estimating ? '预估中…' : `${estimate?.wordCount ?? 0} 词`}
              </dd>
              <dt className="text-muted-foreground">音频</dt>
              <dd className="text-right">
                {selection.audioSlots.length
                  ? estimate
                    ? `${estimate.audioCount} 条`
                    : '—'
                  : '不含音频'}
              </dd>
              <dt className="text-muted-foreground">预估体积</dt>
              <dd className="text-right">
                {estimate ? `约 ${formatExportSize(estimate.estimatedBytes)}` : '—'}
              </dd>
            </dl>
            {estimate?.missingAudio.length ? (
              <Alert>
                <TriangleAlert aria-hidden="true" />
                <AlertDescription>
                  <details>
                    <summary>缺少 {estimate.missingAudio.length} 条音频，仍可导出</summary>
                    <ul className="mt-2 max-h-40 overflow-auto">
                      {estimate.missingAudio.map(({ key, word, slot }) => (
                        <li key={key}>
                          {word}：{ttsContentSlotLabels[slot]}
                        </li>
                      ))}
                    </ul>
                  </details>
                </AlertDescription>
              </Alert>
            ) : null}
            {limitIssue && (
              <Alert variant="destructive">
                <AlertDescription>{limitIssue}</AlertDescription>
              </Alert>
            )}
            {estimateError && (
              <Alert variant="destructive">
                <AlertDescription>
                  {estimateError}
                  <Button type="button" variant="link" size="sm" onClick={() => change(selection)}>
                    重试
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            {state.error && (
              <Alert variant="destructive">
                <AlertDescription>{state.error}</AlertDescription>
              </Alert>
            )}
          </CardContent>
          <CardFooter className="justify-end">
            <LoadingButton
              type="submit"
              loading={submitting}
              disabled={estimating || !estimate?.wordCount || Boolean(limitIssue)}
              loadingLabel="正在创建导出…"
            >
              {target ? (
                <Send aria-hidden="true" data-icon="inline-start" />
              ) : (
                <Download aria-hidden="true" data-icon="inline-start" />
              )}
              {target ? '导出并推送' : '导出并下载'}
            </LoadingButton>
          </CardFooter>
        </Card>
      </div>
      {selection.wordbookIds.map((id) => (
        <input key={id} type="hidden" name="wordbookIds" value={id} />
      ))}
    </form>
  )
}

function ChoiceCard({
  title,
  actions,
  children,
}: {
  title: string
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle>{title}</CardTitle>
        {actions && <CardAction>{actions}</CardAction>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}
