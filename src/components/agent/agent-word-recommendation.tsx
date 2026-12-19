'use client'

import { useId, useState } from 'react'
import { SheetActions } from '@/components/sheet-layout'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'

function NewWordBadge() {
  return (
    <Badge variant="outline">
      <BadgeLabel>新登记</BadgeLabel>
    </Badge>
  )
}

export function AgentWordRecommendation({
  purpose,
  words,
  unregisteredWords = [],
  awaitingConfirmation = false,
  active,
  pending,
  onAdopt,
  onAdjust,
}: {
  purpose: string
  words: string[]
  unregisteredWords?: string[]
  awaitingConfirmation?: boolean
  active: boolean
  pending: boolean
  onAdopt: () => void
  onAdjust: (words: string[]) => void
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [replacements, setReplacements] = useState<string[]>([])
  const visibleWords = words.filter((word) =>
    word.toLowerCase().includes(query.trim().toLowerCase()),
  )
  return (
    <section className="min-w-0 rounded-xl border bg-card p-5" aria-labelledby={`${id}-title`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`${id}-title`} className="text-base font-semibold">
          {purpose} · 推荐词表 · {words.length} 个词
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {unregisteredWords.length ? (
            <Badge variant="outline">
              <BadgeLabel>{unregisteredWords.length} 个将新登记</BadgeLabel>
            </Badge>
          ) : null}
          {awaitingConfirmation ? (
            <Badge variant="status" role="status">
              <BadgeDot tone="warning" />
              <BadgeLabel>等待确认</BadgeLabel>
            </Badge>
          ) : null}
        </div>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {awaitingConfirmation ? '确认针对完整词表，不仅是下方预览。' : '历史推荐，仅供回看。'}
      </p>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-2" aria-label="推荐词预览">
        {words.slice(0, 10).map((word) => (
          <li key={word} className="flex items-center gap-2">
            <span lang="en" className="ctxa-type-word text-base wrap-anywhere">
              {word}
            </span>
            {unregisteredWords.includes(word) ? <NewWordBadge /> : null}
          </li>
        ))}
      </ul>
      {words.length > 10 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          仅预览前 10 个，另有 {words.length - 10} 个。
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger render={<Button type="button" variant="outline" />}>
            查看全部 {words.length} 个词
          </SheetTrigger>
          <SheetContent className="min-h-0 w-full overflow-hidden sm:max-w-lg">
            <SheetHeader>
              <SheetTitle>完整推荐词表 · {words.length} 个词</SheetTitle>
              <SheetDescription>
                搜索不会改变词表；勾选表示希望替换，不会删除或自动确认单词。
              </SheetDescription>
            </SheetHeader>
            <div className="shrink-0 px-4">
              <label htmlFor={`${id}-search`} className="mb-2 block text-sm font-medium">
                搜索推荐词
              </label>
              <Input
                id={`${id}-search`}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="输入单词"
              />
              <p className="mt-2 text-sm text-muted-foreground" role="status">
                显示 {visibleWords.length}/{words.length} 个 · 已标记替换 {replacements.length} 个
              </p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 [scrollbar-gutter:stable]">
              {visibleWords.length ? (
                <ul className="divide-y">
                  {visibleWords.map((word) => (
                    <li key={word} className="flex min-h-11 items-center gap-3 py-3">
                      <Checkbox
                        id={`${id}-${words.indexOf(word)}`}
                        checked={replacements.includes(word)}
                        disabled={!active || pending}
                        onCheckedChange={(checked) =>
                          setReplacements((current) =>
                            checked ? [...current, word] : current.filter((item) => item !== word),
                          )
                        }
                      />
                      <label
                        htmlFor={`${id}-${words.indexOf(word)}`}
                        lang="en"
                        className="ctxa-type-word min-w-0 flex-1 cursor-pointer text-base wrap-anywhere"
                      >
                        {word}
                      </label>
                      {unregisteredWords.includes(word) ? <NewWordBadge /> : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-6 text-base text-muted-foreground">
                  没有匹配的推荐词，请调整搜索内容。
                </p>
              )}
            </div>
            <SheetActions>
              <Button
                type="button"
                disabled={!active || pending || replacements.length === 0}
                onClick={() => {
                  onAdjust(replacements)
                  setOpen(false)
                }}
              >
                调整标记的 {replacements.length} 个词
              </Button>
            </SheetActions>
          </SheetContent>
        </Sheet>
        <Button
          type="button"
          variant="outline"
          disabled={!active || pending}
          onClick={() => onAdjust([])}
        >
          调整选词
        </Button>
        <Button
          type="button"
          disabled={!active || pending || replacements.length > 0}
          onClick={onAdopt}
        >
          {pending ? '正在处理…' : `采用全部 ${words.length} 个词`}
        </Button>
      </div>
      {replacements.length > 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">
          有待替换的词，请先调整词表，或在完整列表中取消标记后采用。
        </p>
      ) : null}
      {active && unregisteredWords.length ? (
        <p className="mt-3 text-sm text-muted-foreground">
          未登记的词会在确认方案时登记为基础词条，不会替换成其他已有词。
        </p>
      ) : null}
    </section>
  )
}
