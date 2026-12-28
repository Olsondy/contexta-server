'use client'

import { Autocomplete } from '@base-ui/react/autocomplete'
import { Hash, Loader2, type LucideIcon, Search } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import { lookupAdminObjectAction } from '@/app/dashboard/(protected)/lookup/actions'
import { searchAdminDestinations } from '@/components/admin-destinations'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Kbd } from '@/components/ui/kbd'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import { cn } from '@/lib/utils'
import type { AdminRole } from '@/modules/auth/roles'
import type { AdminObjectLookup } from '@/modules/lookup/service'

type PanelItem = {
  key: string
  label: string
  detail: string | null
  href: string
  icon: LucideIcon
  monoDetail?: boolean
}

type PanelGroup = { value: string; items: PanelItem[] }

type ObjectLookupState =
  | { id: string; status: 'loading' }
  | { id: string; status: 'error' }
  | { id: string; status: 'done'; result: AdminObjectLookup }

function shortcutHandler(open: () => void) {
  return (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey ||
      !(event.metaKey || event.ctrlKey) ||
      event.key.toLowerCase() !== 'k'
    ) {
      return
    }
    // Shortcuts inside an open dialog (including this panel) belong to that dialog.
    if (
      event.target instanceof Element &&
      event.target.closest('[role="dialog"], [role="alertdialog"]')
    ) {
      return
    }
    event.preventDefault()
    open()
  }
}

/** Header command panel (ADR 0054): jump to a page or section, or open an object by full ID. */
export function AdminCommandSearch({ role }: { role: AdminRole }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [isMac, setIsMac] = useState(false)
  const [objectLookup, setObjectLookup] = useState<ObjectLookupState | null>(null)
  const search = useMemo(() => searchAdminDestinations(query, role), [query, role])
  const objectId = search.objectId

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad|iPod/.test(navigator.platform))
    const handler = shortcutHandler(() => setOpen(true))
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  useEffect(() => {
    if (!objectId) {
      setObjectLookup(null)
      return
    }
    let current = true
    setObjectLookup({ id: objectId, status: 'loading' })
    lookupAdminObjectAction(objectId).then(
      (result) => {
        if (current) setObjectLookup({ id: objectId, status: 'done', result })
      },
      () => {
        if (current) setObjectLookup({ id: objectId, status: 'error' })
      },
    )
    return () => {
      current = false
    }
  }, [objectId])

  const lookup = objectLookup?.id === objectId ? objectLookup : null
  const objectItems: PanelItem[] =
    objectId && lookup?.status === 'done' && lookup.result.status === 'found'
      ? lookup.result.matches.map((match) => ({
          key: `${match.kind}:${match.href}`,
          label: match.label,
          detail: objectId,
          href: match.href,
          icon: Hash,
          monoDetail: true,
        }))
      : []
  const groups: PanelGroup[] = [
    { value: '按 ID 打开', items: objectItems },
    {
      value: '页面与分区',
      items: search.destinations.map((destination) => ({
        key: destination.id,
        label: destination.label,
        detail: destination.parent ?? null,
        href: destination.href,
        icon: destination.icon,
      })),
    },
  ].filter((group) => group.items.length > 0)
  const resultCount = groups.reduce((total, group) => total + group.items.length, 0)

  const objectStatus = !objectId
    ? null
    : !lookup || lookup.status === 'loading'
      ? '正在查找对象…'
      : lookup.status === 'error'
        ? '查找失败，请重试'
        : lookup.result.status === 'found'
          ? null
          : '没有找到可以打开的对象'

  function changeOpen(next: boolean) {
    setOpen(next)
    if (!next) setQuery('')
  }

  function openItem(item: PanelItem) {
    changeOpen(false)
    router.push(item.href)
  }

  const shortcutLabel = isMac ? 'Meta+k' : 'Control+k'

  return (
    <search className="ml-auto flex h-full shrink-0 items-center" aria-label="搜索">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-keyshortcuts={shortcutLabel}
        onClick={() => setOpen(true)}
        className="hidden h-10 w-72 items-center gap-2 rounded-input border border-border bg-background px-3 text-left text-sm text-foreground/70 outline-none transition-colors hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:flex lg:w-80"
      >
        <Search aria-hidden="true" className="size-5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">搜索页面或粘贴 ID…</span>
        <Kbd variant="shortcut" aria-hidden="true">
          <span>{isMac ? '⌘' : 'Ctrl'}</span>
          <span>K</span>
        </Kbd>
      </button>
      <Button
        variant="ghost"
        size="icon"
        className="md:hidden"
        aria-label="搜索页面或粘贴 ID"
        aria-haspopup="dialog"
        aria-keyshortcuts={shortcutLabel}
        onClick={() => setOpen(true)}
      >
        <Search />
      </Button>
      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogContent
          showCloseButton={false}
          motion="none"
          className="top-[12dvh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        >
          <DialogTitle className="sr-only">搜索页面或按 ID 打开</DialogTitle>
          <Autocomplete.Root
            open
            inline
            items={groups}
            filter={null}
            value={query}
            onValueChange={setQuery}
            itemToStringValue={(item: PanelItem) => item.label}
            autoHighlight="always"
            keepHighlight
          >
            <div className="flex items-center gap-2 border-b px-3">
              <Search aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
              <Autocomplete.Input
                aria-label="搜索页面或粘贴完整 ID"
                placeholder="搜索页面，或粘贴完整 ID"
                autoComplete="off"
                spellCheck={false}
                className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
              />
            </div>
            <Autocomplete.Status className="sr-only">
              {objectStatus ?? `${resultCount} 个结果`}
            </Autocomplete.Status>
            {objectStatus ? (
              <p className="flex min-h-11 items-center gap-2 px-4 text-sm text-muted-foreground">
                {lookup?.status === 'loading' || !lookup ? (
                  <Loader2
                    aria-hidden="true"
                    className="size-4 animate-spin motion-reduce:animate-none"
                  />
                ) : null}
                {objectStatus}
              </p>
            ) : null}
            {!objectId ? (
              <Autocomplete.Empty className="flex min-h-24 items-center justify-center text-sm text-muted-foreground empty:hidden">
                没有匹配的页面
              </Autocomplete.Empty>
            ) : null}
            <Autocomplete.List className="relative isolate max-h-[min(60dvh,24rem)] scroll-py-1 overflow-y-auto overscroll-contain p-1 data-empty:hidden">
              <SlidingHighlight track="highlighted" />
              <Autocomplete.Collection>
                {(group: PanelGroup) => (
                  <Autocomplete.Group
                    key={group.value}
                    items={group.items}
                    className="not-last:mb-1"
                  >
                    <Autocomplete.GroupLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      {group.value}
                    </Autocomplete.GroupLabel>
                    <Autocomplete.Collection>
                      {(item: PanelItem) => {
                        const Icon = item.icon
                        return (
                          <Autocomplete.Item
                            key={item.key}
                            value={item}
                            onClick={() => openItem(item)}
                            className="group/command-item flex min-h-11 cursor-default items-center gap-3 rounded-md px-2 text-sm outline-hidden select-none data-highlighted:text-accent-muted-foreground"
                          >
                            <Icon
                              aria-hidden="true"
                              className="size-4 shrink-0 text-muted-foreground group-data-highlighted/command-item:text-accent-muted-foreground"
                            />
                            <span className="min-w-0 truncate font-medium">{item.label}</span>
                            {item.detail ? (
                              <span
                                className={cn(
                                  'ml-auto min-w-0 truncate text-xs text-muted-foreground group-data-highlighted/command-item:text-accent-muted-foreground',
                                  item.monoDetail && 'font-mono',
                                )}
                              >
                                {item.detail}
                              </span>
                            ) : null}
                          </Autocomplete.Item>
                        )
                      }}
                    </Autocomplete.Collection>
                  </Autocomplete.Group>
                )}
              </Autocomplete.Collection>
            </Autocomplete.List>
          </Autocomplete.Root>
        </DialogContent>
      </Dialog>
    </search>
  )
}
