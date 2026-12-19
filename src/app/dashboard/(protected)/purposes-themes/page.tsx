import { Plus, Search } from 'lucide-react'
import type { Metadata } from 'next'
import {
  createContentThemeAction,
  renameLearningPurposeAction,
  setContentThemeArchivedAction,
  setLearningPurposeArchivedAction,
  updateContentThemeAction,
} from '@/app/dashboard/actions/purpose-theme'
import { AlertConfirmButton } from '@/components/action-buttons'
import { FilterChips, FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { ListPopover } from '@/components/list-popover'
import { PurposeRenameDialog } from '@/components/purpose-rename-dialog'
import { type PurposeThemeTab, PurposeThemeTabs } from '@/components/purpose-theme-tabs'
import { ThemeSheet, type ThemeSheetTheme } from '@/components/theme-sheet'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatDateTime } from '@/lib/format'
import { hasAdminPermission } from '@/modules/auth/roles'
import { requireAdminPermission } from '@/modules/auth/service'
import { listLearningPurposesForAdmin } from '@/modules/content/generation/learning-purpose-service'
import type { ContentActor } from '@/modules/content/service-contracts'
import { listThemesForAdmin } from '@/modules/content/theme-service'

export const metadata: Metadata = { title: '用途主题' }

type SearchParams = Promise<Record<string, string | string[] | undefined>>
type ArchivedFilter = 'active' | 'archived' | 'all'

const PATH = '/dashboard/purposes-themes'
const SHOWN_SCENES = 3

function parseParams(searchParams: Record<string, string | string[] | undefined>) {
  const archived = typeof searchParams.archived === 'string' ? searchParams.archived : ''
  return {
    tab: (searchParams.tab === 'themes' ? 'themes' : 'purposes') as PurposeThemeTab,
    query: typeof searchParams.q === 'string' ? searchParams.q.trim().slice(0, 80) : '',
    archived: (['archived', 'all'].includes(archived) ? archived : 'active') as ArchivedFilter,
  }
}

function href(values: Record<string, string | undefined>) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, value)
  const query = params.toString()
  return query ? `${PATH}?${query}` : PATH
}

/** Marks where the search matched, so a result is easy to confirm. */
function MatchedName({ name, query }: { name: string; query: string }) {
  const index = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1
  if (index < 0) return name
  return (
    <>
      {name.slice(0, index)}
      <mark className="rounded-sm bg-accent-muted px-0.5 text-accent-muted-foreground">
        {name.slice(index, index + query.length)}
      </mark>
      {name.slice(index + query.length)}
    </>
  )
}

function Toolbar({
  tab,
  query,
  archived,
  label,
  action,
}: {
  tab: PurposeThemeTab
  query: string
  archived: ArchivedFilter
  label: string
  action?: React.ReactNode
}) {
  const filterParams = { tab, q: query, archived: archived === 'active' ? '' : archived }
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FilterForm aria-label={`筛选${label}`} key={JSON.stringify(filterParams)}>
          <input type="hidden" name="tab" value={tab} />
          <Field className="min-w-0 w-full md:w-60">
            <FieldLabel htmlFor={`${tab}-query`}>{label}名称</FieldLabel>
            <InputGroup>
              <InputGroupAddon align="inline-start">
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                id={`${tab}-query`}
                name="q"
                type="search"
                defaultValue={query}
                maxLength={80}
                placeholder="输入名称的一部分，按回车查找"
              />
            </InputGroup>
          </Field>
          <FilterSelect
            name="archived"
            value={archived}
            allLabel="全部状态"
            allValue="all"
            ariaLabel="归档状态"
            className="w-full md:w-32"
            options={[
              { value: 'active', label: '未归档' },
              { value: 'archived', label: '已归档' },
            ]}
          />
        </FilterForm>
        {action ? (
          <div className="ml-auto flex min-h-11 items-center gap-2 md:min-h-8 pointer-coarse:min-h-11">
            {action}
          </div>
        ) : null}
      </div>
      <FilterChips
        resetHref={href({ tab })}
        searchParams={{
          tab,
          ...(query ? { q: query } : {}),
          ...(archived !== 'active' ? { archived } : {}),
        }}
        filters={[
          { name: 'q', value: query, label: `${label}名称：${query}` },
          {
            name: 'archived',
            value: archived,
            defaultValue: 'active',
            label: `归档状态：${archived === 'all' ? '全部状态' : '已归档'}`,
          },
        ]}
      />
    </>
  )
}

function EmptyRow({
  colSpan,
  noun,
  filtered,
}: {
  colSpan: number
  noun: string
  filtered: boolean
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="h-56 whitespace-normal">
        <Empty>
          <EmptyHeader>
            <EmptyTitle>{filtered ? `没有符合条件的${noun}` : `还没有${noun}`}</EmptyTitle>
            {filtered ? <EmptyDescription>调整或清除筛选条件后重试。</EmptyDescription> : null}
          </EmptyHeader>
        </Empty>
      </TableCell>
    </TableRow>
  )
}

function archiveDescription(wordbookCount: number) {
  return `归档后不能再用于新方案、新词本和人工录入。${
    wordbookCount > 0 ? `已有的 ${wordbookCount} 本词本、` : '已有的'
  }内容和已发布版本不受影响，可随时恢复。`
}

async function PurposesPanel({
  query,
  archived,
  actor,
  canUpdate,
}: {
  query: string
  archived: ArchivedFilter
  actor: ContentActor
  canUpdate: boolean
}) {
  const purposes = await listLearningPurposesForAdmin({ query, archived }, actor)
  const colSpan = canUpdate ? 5 : 4
  return (
    <>
      <Toolbar tab="purposes" query={query} archived={archived} label="用途" />
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableCaption className="sr-only">学习用途列表</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>学习用途</TableHead>
              <TableHead>内容主题</TableHead>
              <TableHead>词本</TableHead>
              <TableHead>创建时间</TableHead>
              {canUpdate ? <TableHead className="text-right">操作</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {purposes.length === 0 ? (
              <EmptyRow
                colSpan={colSpan}
                noun="学习用途"
                filtered={Boolean(query || archived !== 'active')}
              />
            ) : null}
            {purposes.map((purpose) => (
              <TableRow
                key={purpose.id}
                className={purpose.archivedAt ? 'text-muted-foreground' : undefined}
              >
                <TableCell className="min-w-40 max-w-60 wrap-anywhere font-medium whitespace-normal">
                  <MatchedName name={purpose.name} query={query} />
                  {purpose.archivedAt ? (
                    <Badge variant="outline" className="ml-2">
                      已归档
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell>
                  <ListPopover
                    label={`${purpose.themes.length} 个`}
                    ariaLabel={`查看${purpose.name}的 ${purpose.themes.length} 个内容主题`}
                    items={purpose.themes.map((theme) => ({ key: theme.id, primary: theme.name }))}
                  />
                </TableCell>
                <TableCell>
                  <ListPopover
                    label={`${purpose.wordbooks.length} 本`}
                    ariaLabel={`查看${purpose.name}的 ${purpose.wordbooks.length} 本词本`}
                    items={purpose.wordbooks.map((book) => ({
                      key: book.id,
                      primary: book.name,
                      secondary: book.themeName,
                    }))}
                  />
                </TableCell>
                <TableCell className="text-muted-foreground tabular-nums">
                  {formatDateTime(purpose.createdAt)}
                </TableCell>
                {canUpdate ? (
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      {purpose.archivedAt ? null : (
                        <PurposeRenameDialog
                          purpose={{ id: purpose.id, name: purpose.name }}
                          action={renameLearningPurposeAction.bind(null, purpose.id)}
                        />
                      )}
                      <AlertConfirmButton
                        action={setLearningPurposeArchivedAction.bind(
                          null,
                          purpose.id,
                          !purpose.archivedAt,
                        )}
                        triggerLabel={purpose.archivedAt ? '恢复' : '归档'}
                        title={
                          purpose.archivedAt
                            ? `恢复学习用途“${purpose.name}”？`
                            : `归档学习用途“${purpose.name}”？`
                        }
                        description={
                          purpose.archivedAt
                            ? '恢复后可再用于新方案和新词本。'
                            : archiveDescription(purpose.wordbooks.length)
                        }
                        confirmLabel={purpose.archivedAt ? '确认恢复' : '确认归档'}
                        triggerVariant={purpose.archivedAt ? 'outline' : 'destructive'}
                        confirmVariant={purpose.archivedAt ? 'default' : 'destructive'}
                      />
                    </div>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  )
}

async function ThemesPanel({
  query,
  archived,
  actor,
  canCreate,
  canUpdate,
}: {
  query: string
  archived: ArchivedFilter
  actor: ContentActor
  canCreate: boolean
  canUpdate: boolean
}) {
  const [themes, allThemes] = await Promise.all([
    listThemesForAdmin({ query, archived }, actor),
    listThemesForAdmin({ archived: 'all' }, actor),
  ])
  const sheetTheme = (theme: (typeof allThemes)[number]): ThemeSheetTheme => ({
    id: theme.id,
    name: theme.name,
    archived: Boolean(theme.archivedAt),
    scenes: theme.scope.scenes,
    scopeRevisionId: theme.scope.id,
    revisionNumber: theme.scope.revisionNumber,
  })
  const similarPool = allThemes.map(sheetTheme)
  const colSpan = canUpdate ? 6 : 5
  return (
    <>
      <Toolbar
        tab="themes"
        query={query}
        archived={archived}
        label="主题"
        action={
          canCreate ? (
            <ThemeSheet
              themes={similarPool}
              action={createContentThemeAction}
              setArchivedAction={setContentThemeArchivedAction}
              canRestore={canUpdate}
              trigger={
                <Button>
                  <Plus data-icon="inline-start" />
                  新建主题
                </Button>
              }
            />
          ) : undefined
        }
      />
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableCaption className="sr-only">内容主题列表</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>内容主题</TableHead>
              <TableHead>场景</TableHead>
              <TableHead>范围</TableHead>
              <TableHead>词本</TableHead>
              <TableHead>更新时间</TableHead>
              {canUpdate ? <TableHead className="text-right">操作</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {themes.length === 0 ? (
              <EmptyRow
                colSpan={colSpan}
                noun="内容主题"
                filtered={Boolean(query || archived !== 'active')}
              />
            ) : null}
            {themes.map((theme) => {
              const shown = theme.scope.scenes.slice(0, SHOWN_SCENES)
              const rest = theme.scope.scenes.slice(SHOWN_SCENES)
              return (
                <TableRow
                  key={theme.id}
                  className={theme.archivedAt ? 'text-muted-foreground' : undefined}
                >
                  <TableCell className="min-w-36 max-w-56 wrap-anywhere font-medium whitespace-normal">
                    <MatchedName name={theme.name} query={query} />
                    {theme.archivedAt ? (
                      <Badge variant="outline" className="ml-2">
                        已归档
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    <div className="flex max-w-md flex-wrap items-center gap-1">
                      {shown.map((scene) => (
                        <Badge key={scene} variant="secondary" className="max-w-56">
                          <span className="truncate">{scene}</span>
                        </Badge>
                      ))}
                      {rest.length > 0 ? (
                        <ListPopover
                          label={`+${rest.length}`}
                          ariaLabel={`查看${theme.name}的全部 ${theme.scope.scenes.length} 个场景`}
                          items={theme.scope.scenes.map((scene) => ({
                            key: scene,
                            primary: scene,
                          }))}
                        />
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="tabular-nums">v{theme.scope.revisionNumber}</TableCell>
                  <TableCell>
                    <ListPopover
                      label={`${theme.wordbooks.length} 本`}
                      ariaLabel={`查看使用${theme.name}的 ${theme.wordbooks.length} 本词本`}
                      items={theme.wordbooks.map((book) => ({
                        key: book.id,
                        primary: book.name,
                        secondary: book.purposeName,
                      }))}
                    />
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums">
                    {formatDateTime(theme.updatedAt)}
                  </TableCell>
                  {canUpdate ? (
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-2">
                        {theme.archivedAt ? null : (
                          <ThemeSheet
                            theme={sheetTheme(theme)}
                            themes={similarPool}
                            action={updateContentThemeAction.bind(null, theme.id)}
                            setArchivedAction={setContentThemeArchivedAction}
                            canRestore={canUpdate}
                            trigger={
                              <Button variant="outline" size="sm">
                                编辑
                              </Button>
                            }
                          />
                        )}
                        <AlertConfirmButton
                          action={setContentThemeArchivedAction.bind(
                            null,
                            theme.id,
                            !theme.archivedAt,
                          )}
                          triggerLabel={theme.archivedAt ? '恢复' : '归档'}
                          title={
                            theme.archivedAt
                              ? `恢复内容主题“${theme.name}”？`
                              : `归档内容主题“${theme.name}”？`
                          }
                          description={
                            theme.archivedAt
                              ? '恢复后可再用于新方案和新词本。'
                              : archiveDescription(theme.wordbooks.length)
                          }
                          confirmLabel={theme.archivedAt ? '确认恢复' : '确认归档'}
                          triggerVariant={theme.archivedAt ? 'outline' : 'destructive'}
                          confirmVariant={theme.archivedAt ? 'default' : 'destructive'}
                        />
                      </div>
                    </TableCell>
                  ) : null}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </>
  )
}

export default async function PurposesThemesPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await requireAdminPermission({ content: ['read'] })
  const params = parseParams(await searchParams)
  const actor = { adminUserId: session.user.id, role: session.user.role }
  const canCreate = hasAdminPermission(session.user.role, { content: ['create'] })
  const canUpdate = hasAdminPermission(session.user.role, { content: ['update'] })
  const panelProps = { query: params.query, archived: params.archived, actor }

  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <h1 className="sr-only">用途主题</h1>
      <PurposeThemeTabs
        tab={params.tab}
        hrefs={{ purposes: href({ tab: 'purposes' }), themes: href({ tab: 'themes' }) }}
        purposes={
          params.tab === 'purposes' ? <PurposesPanel {...panelProps} canUpdate={canUpdate} /> : null
        }
        themes={
          params.tab === 'themes' ? (
            <ThemesPanel {...panelProps} canCreate={canCreate} canUpdate={canUpdate} />
          ) : null
        }
      />
    </div>
  )
}
