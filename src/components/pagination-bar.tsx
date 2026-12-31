import { ChevronLeft, ChevronRight } from 'lucide-react'
import { FilterSelect } from '@/components/filter-select'
import { PendingLink } from '@/components/pending-navigation'
import { Button } from '@/components/ui/button'
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
} from '@/components/ui/pagination'

/** Bounded page window: first/last plus the current page and its neighbours. */
export function paginationPages(
  page: number,
  totalPages: number,
): Array<number | 'before' | 'after'> {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1)
  const start = Math.max(2, Math.min(page - 1, totalPages - 3))
  const end = Math.min(totalPages - 1, Math.max(page + 1, 4))
  return [
    1,
    ...(start > 2 ? ['before' as const] : []),
    ...Array.from({ length: end - start + 1 }, (_, i) => start + i),
    ...(end < totalPages - 1 ? ['after' as const] : []),
    totalPages,
  ]
}

export function PaginationBar({
  page,
  pageSize,
  total,
  searchParams = {},
  numbered: _numbered,
  hrefForPage,
  label = '分页',
  unit = '条',
  scroll = true,
  compact = false,
  pageSizeOptions,
}: {
  page: number
  pageSize: number
  total: number
  searchParams?: Record<string, string>
  numbered?: boolean
  hrefForPage?: (page: number) => string
  label?: string
  unit?: string
  scroll?: boolean
  compact?: boolean
  /** Lets the reader choose the page size, kept in the URL as `size`; the first one is the default. */
  pageSizeOptions?: readonly number[]
}) {
  const totalPages = Math.max(Math.ceil(total / pageSize), 1)

  function href(target: number) {
    if (hrefForPage) return hrefForPage(target)
    const params = new URLSearchParams(searchParams)
    params.set('page', String(target))
    return `?${params.toString()}`
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground" role="status">
          {compact ? (
            <>
              <span aria-hidden="true">
                {page} / {totalPages} 页 · {total} {unit}
              </span>
              <span className="sr-only">
                第 {page} / {totalPages} 页 · 共 {total} {unit} · 每页 {pageSize} {unit}
              </span>
            </>
          ) : (
            <>
              第 {page} / {totalPages} 页 · 共 {total} {unit}
              {pageSizeOptions ? null : ` · 每页 ${pageSize} ${unit}`}
            </>
          )}
        </p>
        {pageSizeOptions ? (
          <FilterSelect
            name="size"
            value={pageSize === pageSizeOptions[0] ? '' : String(pageSize)}
            allLabel={`每页 ${pageSizeOptions[0]} ${unit}`}
            ariaLabel="每页数量"
            hideLabel
            className="w-32"
            options={pageSizeOptions
              .slice(1)
              .map((size) => ({ value: String(size), label: `每页 ${size} ${unit}` }))}
          />
        ) : null}
      </div>
      <div className="min-w-0 max-w-full overflow-x-auto">
        <Pagination aria-label={label} className="w-auto">
          <PaginationContent className="gap-1">
            <PaginationItem>
              <Button
                variant="navigation"
                size={compact ? 'icon-sm' : 'sm'}
                disabled={page <= 1}
                aria-label="上一页"
                render={
                  page > 1 ? (
                    <PendingLink prefetch={false} scroll={scroll} href={href(page - 1)} />
                  ) : undefined
                }
              >
                <ChevronLeft data-icon="inline-start" />
                <span className={compact ? 'sr-only' : undefined}>上一页</span>
              </Button>
            </PaginationItem>
            {paginationPages(page, totalPages).map((item) => (
              <PaginationItem key={item}>
                {typeof item === 'number' ? (
                  <Button
                    variant="navigation"
                    size="icon-sm"
                    render={
                      <PendingLink
                        prefetch={false}
                        scroll={scroll}
                        href={href(item)}
                        aria-label={`第 ${item} 页`}
                        aria-current={item === page ? 'page' : undefined}
                      />
                    }
                  >
                    {item}
                  </Button>
                ) : (
                  <PaginationEllipsis className="size-7 text-muted-foreground [&_svg]:size-3.5" />
                )}
              </PaginationItem>
            ))}
            <PaginationItem>
              <Button
                variant="navigation"
                size={compact ? 'icon-sm' : 'sm'}
                disabled={page >= totalPages}
                aria-label="下一页"
                render={
                  page < totalPages ? (
                    <PendingLink prefetch={false} scroll={scroll} href={href(page + 1)} />
                  ) : undefined
                }
              >
                <span className={compact ? 'sr-only' : undefined}>下一页</span>
                <ChevronRight data-icon="inline-end" />
              </Button>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </div>
    </div>
  )
}
