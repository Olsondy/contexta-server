'use client'

import { FolderPlus, Search, X } from 'lucide-react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useActionState, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { FilterForm } from '@/components/filter-form'
import { PaginationBar } from '@/components/pagination-bar'
import { RevisionStatusBadge } from '@/components/status-badges'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import type { WordbookCandidateWordDto } from '@/modules/content/generation/wordbook-service'

const MAX_SELECTION = 100

/**
 * Words outside this wordbook, loaded only when the operator opens the dialog. Any unarchived word
 * can join; its content here is the version line of the wordbook's purpose and theme (ADR 0091).
 * The selection is kept while paging and searching, and stays visible above the table.
 */
export function WordbookAddMembersDialog({
  wordbookName,
  purposeName,
  themeName,
  purposeId,
  themeId,
  action,
  candidates,
  total,
  page,
  pageSize,
  inWordbookCount,
  query,
  closeHref,
}: {
  wordbookName: string
  purposeName: string
  themeName: string
  /** Word links open this scope's exact version. */
  purposeId: string
  themeId: string
  action: (state: ContentActionState, formData: FormData) => Promise<ContentActionState>
  /** The current page of words that can join the wordbook. */
  candidates: WordbookCandidateWordDto[]
  total: number
  page: number
  pageSize: number
  inWordbookCount: number
  query: string
  closeHref: string
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  // Kept across pages and searches; the lemma is remembered so the list stays readable.
  const [selected, setSelected] = useState<Map<string, string>>(new Map())
  const [state, formAction, pending] = useActionState(action, {})
  const pageSelected = candidates.filter((candidate) => selected.has(candidate.id)).length
  const allSelected = candidates.length > 0 && pageSelected === candidates.length
  const someSelected = pageSelected > 0 && !allSelected

  function hrefForPage(target: number) {
    const params = new URLSearchParams(searchParams.toString())
    params.set('candidatePage', String(target))
    return `?${params}`
  }

  function change(items: WordbookCandidateWordDto[], checked: boolean) {
    setSelected((current) => {
      const next = new Map(current)
      for (const item of items) {
        if (!checked) next.delete(item.id)
        else if (!next.has(item.id)) {
          if (next.size >= MAX_SELECTION) {
            toast.error(`一次最多选择 ${MAX_SELECTION} 个词条`)
            break
          }
          next.set(item.id, item.lemma)
        }
      }
      return next
    })
  }

  useEffect(() => {
    if (!state.success) return
    toast.success(state.success)
    router.push(closeHref, { scroll: false })
    router.refresh()
  }, [state, router, closeHref])

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) router.push(closeHref, { scroll: false })
      }}
    >
      <DialogContent className="flex max-h-[min(88dvh,48rem)] flex-col gap-0 overflow-hidden p-0 text-base sm:max-w-3xl">
        <DialogHeader className="p-4 pr-12">
          <DialogTitle>添加词条</DialogTitle>
          <DialogDescription>
            {wordbookName} · 用途：{purposeName} · 主题：{themeName}
          </DialogDescription>
        </DialogHeader>
        <div className="px-4 pb-4">
          <FilterForm
            key={query}
            aria-label="搜索可加入词条"
            resetParams={['candidatePage']}
            className="md:w-80"
          >
            <InputGroup className="w-full">
              <InputGroupAddon align="inline-start">
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                name="candidate"
                defaultValue={query}
                placeholder="搜索可加入的词条，按回车查找"
                aria-label="搜索可加入词条"
              />
            </InputGroup>
          </FilterForm>
        </div>
        {selected.size > 0 ? (
          <div className="flex flex-col gap-2 border-t px-4 py-3 sm:flex-row sm:items-start">
            <span className="shrink-0 text-sm text-muted-foreground sm:pt-1" role="status">
              已选 {selected.size} 个词条
            </span>
            <ul
              aria-label="已选词条"
              className="flex max-h-20 min-w-0 flex-1 flex-wrap gap-1.5 overflow-y-auto overscroll-contain p-0.5"
            >
              {[...selected].map(([id, lemma]) => (
                <li key={id}>
                  <Badge variant="outline" className="h-7 gap-1 pr-0.5 pl-2.5">
                    <span lang="en" className="ctxa-type-word">
                      {lemma}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`移除 ${lemma}`}
                      disabled={pending}
                      onClick={() =>
                        setSelected((current) => {
                          const next = new Map(current)
                          next.delete(id)
                          return next
                        })
                      }
                    >
                      <X />
                    </Button>
                  </Badge>
                </li>
              ))}
            </ul>
            <Button
              type="button"
              variant="ghost"
              className="self-start"
              disabled={pending}
              onClick={() => setSelected(new Map())}
            >
              <X aria-hidden="true" data-icon="inline-start" />
              清空选择
            </Button>
          </div>
        ) : null}
        <form
          action={formAction}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-t"
        >
          {[...selected.keys()].map((wordId) => (
            <input key={wordId} type="hidden" name="wordIds" value={wordId} />
          ))}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
            {state.error ? (
              <Alert variant="destructive">
                <AlertDescription>{state.error}</AlertDescription>
              </Alert>
            ) : null}
            {inWordbookCount > 0 ? (
              <p className="text-sm text-muted-foreground">
                {candidates.length > 0
                  ? `另有 ${inWordbookCount} 个匹配词条已在词本中，未在此列出。`
                  : `匹配到的 ${inWordbookCount} 个词条已在词本中。`}
              </p>
            ) : null}
            {candidates.length > 0 ? (
              <div className="rounded-lg border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          aria-label="选择本页全部可加入词条"
                          checked={allSelected}
                          indeterminate={someSelected}
                          disabled={pending}
                          onCheckedChange={(checked) => change(candidates, checked)}
                        />
                      </TableHead>
                      <TableHead>单词</TableHead>
                      <TableHead>本词本内容</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {candidates.map((candidate) => {
                      const isSelected = selected.has(candidate.id)
                      return (
                        <TableRow
                          key={candidate.id}
                          data-state={isSelected ? 'selected' : undefined}
                        >
                          <TableCell className="align-top">
                            <Checkbox
                              aria-label={`选择 ${candidate.lemma}`}
                              checked={isSelected}
                              disabled={pending}
                              onCheckedChange={(checked) => change([candidate], checked)}
                            />
                          </TableCell>
                          <TableCell className="align-top">
                            {candidate.latest ? (
                              <Link
                                href={`/dashboard/words/${candidate.id}?purpose=${purposeId}&theme=${themeId}&revision=${candidate.latest.revisionId}`}
                                target="_blank"
                                rel="noreferrer"
                                lang="en"
                                className="ctxa-type-word font-medium underline-offset-4 hover:underline"
                              >
                                {candidate.lemma}
                              </Link>
                            ) : (
                              <span lang="en" className="ctxa-type-word font-medium">
                                {candidate.lemma}
                              </span>
                            )}
                            {candidate.membership === 'archived' ? (
                              <Badge variant="status" className="ml-2">
                                <BadgeDot />
                                <BadgeLabel>曾移除</BadgeLabel>
                              </Badge>
                            ) : null}
                          </TableCell>
                          <TableCell className="align-top whitespace-normal">
                            {candidate.latest ? (
                              <RevisionStatusBadge
                                status={candidate.latest.status}
                                revisionNumber={candidate.latest.revisionNumber}
                              />
                            ) : (
                              <span className="text-muted-foreground">未生成</span>
                            )}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p>没有可加入的词条。</p>
            )}
            {total > pageSize ? (
              <PaginationBar
                page={page}
                pageSize={pageSize}
                total={total}
                hrefForPage={hrefForPage}
                label="可加入词条分页"
                unit="个词条"
                scroll={false}
              />
            ) : null}
          </div>
          <DialogFooter className="m-0 items-center rounded-none sm:justify-between">
            <span className="text-sm text-muted-foreground">
              一次最多选择 {MAX_SELECTION} 个词条
            </span>
            <LoadingButton
              type="submit"
              loading={pending}
              loadingLabel="正在加入词本…"
              disabled={selected.size === 0}
            >
              <FolderPlus aria-hidden="true" data-icon="inline-start" />
              加入所选词条（{selected.size}）
            </LoadingButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
