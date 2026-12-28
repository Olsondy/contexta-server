import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  ChevronRight,
  CircleAlert,
  Clock3,
  MessageSquare,
} from 'lucide-react'
import Link from 'next/link'
import type { CSSProperties, ReactNode } from 'react'
import { FilterForm } from '@/components/filter-form'
import { FilterSelect } from '@/components/filter-select'
import { TrendChart } from '@/components/overview/charts'
import {
  OverviewNumber,
  OverviewPresets,
  OverviewRange,
  RefreshOverview,
} from '@/components/overview/controls'
import { OverviewQualitySection } from '@/components/overview/quality-section'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { WordbookCoverImage } from '@/components/wordbook-cover-image'
import { formatDateTime } from '@/lib/format'
import { getWordbookCoverPreset } from '@/modules/content/wordbook-cover-presets'
import { wechatSceneNames } from '@/modules/learner-identity/acquisition'
import type { BookUsageFilter, DateRange } from '@/modules/operational-overview/contracts'
import type { DashboardResult } from '@/modules/operational-overview/service'
import styles from './overview.module.css'

const number = (value: number | undefined) =>
  value === undefined ? '—' : <OverviewNumber value={value} />
function sceneLabel(scene: number | null) {
  if (scene === null) return '未知'
  const name = wechatSceneNames[scene]
  return name ? `${name}（${scene}）` : String(scene)
}
function retention(retained: number, eligible: number) {
  return eligible ? `${Math.round((retained / eligible) * 100)}%（${retained}/${eligible}）` : '—'
}
export function OverviewUpdated({
  block,
  label = '更新于',
}: {
  block: { status: string; asOf?: string }
  label?: string
}) {
  return block.asOf ? (
    <p className="mt-3 text-xs text-muted-foreground tabular-nums">
      {label} {formatDateTime(new Date(block.asOf))}
    </p>
  ) : null
}
export function OverviewError() {
  return (
    <div className="flex min-h-28 flex-wrap items-center justify-center gap-3 text-sm" role="alert">
      <CircleAlert aria-hidden="true" className="size-4 text-destructive" />
      <span>暂时无法读取，请重试</span>
      <RefreshOverview />
    </div>
  )
}
export function OverviewSection({
  id,
  title,
  href,
  link,
  children,
  description,
}: {
  description?: ReactNode
  id: string
  title: string
  href: string
  link: string
  children: ReactNode
}) {
  return (
    <section
      id={`overview-${id}`}
      tabIndex={-1}
      className="min-w-0 scroll-mt-6 outline-none"
      aria-labelledby={`overview-${id}-title`}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h2 id={`overview-${id}-title`} className={styles.sectionTitle}>
            {title}
          </h2>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        <Button variant="link" render={<Link href={href} />}>
          {link}
          <ArrowUpRight aria-hidden="true" data-icon="inline-end" />
        </Button>
      </div>
      {children}
    </section>
  )
}
function Empty({ children }: { children: ReactNode }) {
  return <p className="py-9 text-center text-sm text-muted-foreground">{children}</p>
}
export function OverviewDashboard({
  data,
  range,
  today,
  rangeError,
  books,
  query,
}: {
  data: DashboardResult
  range: DateRange
  today: string
  rangeError?: string
  books: BookUsageFilter
  query: Record<string, string | undefined>
}) {
  const stock = data.stock.status === 'ready' ? data.stock.data : undefined
  const totals = data.totals.status === 'ready' ? data.totals.data : undefined
  const learning = data.learning?.status === 'ready' ? data.learning.data : undefined
  const tasks = data.tasks.status === 'ready' ? data.tasks.data : undefined
  const publish = data.publishing.status === 'ready' ? data.publishing.data : undefined
  function href(changes: Record<string, string | null>) {
    const params = new URLSearchParams(
      Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined),
    )
    params.delete('refresh')
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) params.delete(key)
      else params.set(key, value)
    }
    return `/dashboard?${params}#overview-learning`
  }
  const metrics = [
    { label: '基础词条', note: '词条总量', value: stock?.words, href: '#overview-content' },
    { label: '发布词本', note: '当前生效', value: stock?.published, href: '#overview-publishing' },
    { label: '任务总数', note: '累计生成任务', value: totals?.tasks, href: '#overview-tasks' },
    ...(data.access.learn
      ? [
          {
            label: '学习用户',
            note: '学习用户总量',
            value: stock?.accounts,
            href: '#overview-learning',
          },
        ]
      : []),
    ...(data.access.model
      ? [
          {
            label: '模型生产',
            note: '累计生成版本',
            value: totals?.modelVersions,
            href: '/dashboard/settings/generation?section=overview',
          },
        ]
      : []),
  ]
  return (
    <div data-slot="admin-page" className={styles.dashboard}>
      <header className={styles.header}>
        <div>
          <h1 className={styles.title}>运营概览</h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>
              {range.from.replaceAll('-', '.')} — {range.to.replaceAll('-', '.')}
            </span>
            <span aria-hidden="true">·</span>
            <span>{range.timeZone}</span>
            <details>
              <summary className="w-fit cursor-pointer">数据更新时间</summary>
              <OverviewUpdated block={data.stock} label="当前数量更新于" />
              <OverviewUpdated block={data.totals} label="累计数量更新于" />
            </details>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {data.access.learn && <OverviewPresets from={range.from} to={range.to} today={today} />}
          <RefreshOverview />
          <Button render={<Link href="/dashboard/content-plans" />}>
            <MessageSquare aria-hidden="true" data-icon="inline-start" />
            内容助手
          </Button>
        </div>
      </header>
      <section
        data-stagger=""
        className={styles.metrics}
        style={{ '--metric-count': metrics.length } as CSSProperties}
        aria-label="综合运营数据"
      >
        {metrics.map((item) => (
          <Link key={item.label} href={item.href} className={styles.metric}>
            <span className={styles.metricLabel}>
              {item.label}
              <ArrowRight aria-hidden="true" />
            </span>
            <strong className={styles.metricValue}>{number(item.value)}</strong>
            <span className={styles.metricNote}>{item.note}</span>
          </Link>
        ))}
      </section>
      <div className={styles.stack}>
        {(data.stock.status === 'error' || data.totals.status === 'error') && <OverviewError />}
        {data.access.learn && (
          <section
            id="overview-learning"
            tabIndex={-1}
            aria-labelledby="learning-title"
            className="min-w-0 scroll-mt-6 outline-none"
          >
            <div className={styles.trend}>
              <div className={styles.trendHeader}>
                <div>
                  <h2 id="learning-title" className={styles.sectionTitle}>
                    学习与注册趋势
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {range.from.replaceAll('-', '.')} — {range.to.replaceAll('-', '.')}
                  </p>
                </div>
                <OverviewRange from={range.from} to={range.to} today={today} presets={false} />
              </div>
              {rangeError && (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {rangeError}
                </p>
              )}
              {data.learning?.status === 'error' ? (
                <OverviewError />
              ) : learning ? (
                <>
                  <div className={styles.learningTotals}>
                    <div>
                      <strong className={styles.learningValue}>{number(learning.learners)}</strong>
                      <span className="text-xs text-muted-foreground">期间学习人数</span>
                    </div>
                    <div>
                      <strong className={styles.learningValue}>
                        {number(learning.registrations)}
                      </strong>
                      <span className="text-xs text-muted-foreground">期间注册人数</span>
                    </div>
                  </div>
                  {learning.learners || learning.registrations ? (
                    <TrendChart points={learning.points} kind="learning" />
                  ) : (
                    <Empty>所选日期暂无注册或学习记录</Empty>
                  )}
                  <details className="mt-3 text-sm">
                    <summary className="w-fit cursor-pointer text-muted-foreground">
                      查看逐日数据与说明
                    </summary>
                    <p className="my-3 text-muted-foreground">
                      同一用户在所选日期内学习多次，期间人数只计一次；每天的人数分别统计。
                    </p>
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>日期</TableHead>
                          <TableHead className="text-right">学习人数</TableHead>
                          <TableHead className="text-right">注册人数</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {learning.points.map((row) => (
                          <TableRow key={row.date}>
                            <TableCell className="tabular-nums">{row.date}</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {row.learners}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {row.registrations}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </details>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    {data.learning && <OverviewUpdated block={data.learning} />}
                    <Button variant="link" render={<Link href="/dashboard/learners" />}>
                      学习者管理
                      <ArrowUpRight aria-hidden="true" data-icon="inline-end" />
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
            <div className="mt-4 border-t pt-3.5">
              <Button
                variant="link"
                render={
                  <Link
                    href={href({ books: query.books === 'open' ? null : 'open', bookPage: null })}
                    scroll={false}
                  />
                }
                aria-expanded={query.books === 'open'}
              >
                <ChevronRight
                  aria-hidden="true"
                  className={query.books === 'open' ? 'rotate-90' : ''}
                />
                按词本查看学习使用
              </Button>
              <span className="ml-3 text-xs text-muted-foreground">
                {range.from.replaceAll('-', '.')} — {range.to.replaceAll('-', '.')}
              </span>
              {query.books === 'open' && (
                <div className="mt-3 space-y-3">
                  <FilterForm resetParams={['bookPage', 'refresh']}>
                    <div className="space-y-2">
                      <Label htmlFor="overview-book-query">查找词本</Label>
                      <Input
                        id="overview-book-query"
                        name="bookQuery"
                        defaultValue={books.query}
                        placeholder="词本名称或学习用途"
                      />
                    </div>
                    <FilterSelect
                      name="bookSort"
                      ariaLabel="排序"
                      allLabel="学习人数由高到低"
                      allValue="people"
                      value={books.sort}
                      options={[{ value: 'name', label: '按词本名称' }]}
                    />
                  </FilterForm>
                  {data.usage?.status === 'error' ? (
                    <OverviewError />
                  ) : data.usage?.status === 'ready' ? (
                    <>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>词本</TableHead>
                            <TableHead>学习用途</TableHead>
                            <TableHead className="text-right">期间学习人数</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {data.usage.data.items.map((row) => (
                            <TableRow key={row.id}>
                              <TableCell>
                                <Link href={`/dashboard/wordbooks/${row.id}`}>{row.name}</Link>
                              </TableCell>
                              <TableCell>{row.purpose}</TableCell>
                              <TableCell className="text-right tabular-nums">
                                {row.learners}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                      {!data.usage.data.items.length && <Empty>没有符合条件的词本</Empty>}
                      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                        <span>
                          共 {data.usage.data.total} 本 · 第 {books.page} 页
                        </span>
                        <div className="flex gap-2">
                          {books.page > 1 && (
                            <Button
                              variant="outline"
                              render={
                                <Link
                                  href={href({ bookPage: String(books.page - 1) })}
                                  scroll={false}
                                />
                              }
                            >
                              上一页
                            </Button>
                          )}
                          {books.page * 5 < data.usage.data.total && (
                            <Button
                              variant="outline"
                              render={
                                <Link
                                  href={href({ bookPage: String(books.page + 1) })}
                                  scroll={false}
                                />
                              }
                            >
                              下一页
                            </Button>
                          )}
                        </div>
                      </div>
                      <OverviewUpdated block={data.usage} />
                    </>
                  ) : null}
                </div>
              )}
            </div>
            <div className="mt-4 border-t pt-3.5">
              <Button
                variant="link"
                render={
                  <Link
                    href={href({ sources: query.sources === 'open' ? null : 'open' })}
                    scroll={false}
                  />
                }
                aria-expanded={query.sources === 'open'}
              >
                <ChevronRight
                  aria-hidden="true"
                  className={query.sources === 'open' ? 'rotate-90' : ''}
                />
                按获客来源查看新增与留存
              </Button>
              <span className="ml-3 text-xs text-muted-foreground">
                {range.from.replaceAll('-', '.')} — {range.to.replaceAll('-', '.')}
              </span>
              {query.sources === 'open' &&
                (data.acquisition?.status === 'error' ? (
                  <OverviewError />
                ) : data.acquisition?.status === 'ready' ? (
                  <div className="mt-3 space-y-3">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>渠道</TableHead>
                          <TableHead>进入方式</TableHead>
                          <TableHead className="text-right">新增账户</TableHead>
                          <TableHead className="text-right">次日留存</TableHead>
                          <TableHead className="text-right">7 日留存</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.acquisition.data.items.map((row) => (
                          <TableRow
                            key={`${row.channel ?? ''}:${row.scene ?? ''}:${row.challenge}`}
                          >
                            <TableCell>{row.channel ?? '—'}</TableCell>
                            <TableCell>
                              {row.challenge
                                ? `单题挑战 · ${sceneLabel(row.scene)}`
                                : sceneLabel(row.scene)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {row.accounts}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {retention(row.d1Retained, row.d1Eligible)}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {retention(row.d7Retained, row.d7Eligible)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                    {!data.acquisition.data.items.length && <Empty>所选日期没有新增账户</Empty>}
                    <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                      {(
                        [
                          ['分享的挑战', data.acquisition.data.challenges.shares],
                          ['打开', data.acquisition.data.challenges.opens],
                          ['作答', data.acquisition.data.challenges.answers],
                          ['答对', data.acquisition.data.challenges.correct],
                          ['带来新账户', data.acquisition.data.challenges.newAccounts],
                        ] as const
                      ).map(([label, value]) => (
                        <div key={label} className="flex gap-1.5">
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd className="tabular-nums">{value}</dd>
                        </div>
                      ))}
                    </dl>
                    <p className="text-xs text-muted-foreground">
                      按账户注册日计算：次日或第 7 天完成过题组算留存；尚未到达该天的账户不计入。
                    </p>
                    <OverviewUpdated block={data.acquisition} />
                  </div>
                ) : null)}
            </div>
          </section>
        )}
        <div className={data.access.learn ? styles.taskSection : undefined}>
          <OverviewSection id="tasks" title="生成任务" href="/dashboard/tasks" link="任务中心">
            {!tasks ? (
              <OverviewError />
            ) : (
              <>
                <div className={styles.taskSummary}>
                  <SlidingHighlight className={styles.taskHighlight} />
                  {(
                    [
                      ['需处理', tasks.failed, 'failed', CircleAlert, '生成失败'],
                      ['排队中', tasks.pending, 'pending', Clock3, '等待开始'],
                      ['生成中', tasks.running, 'running', Activity, '正在生成内容'],
                    ] as const
                  ).map(([label, value, status, Icon, note]) => (
                    <Link
                      key={status}
                      data-highlight-item=""
                      href={`/dashboard/tasks?status=${status === 'failed' ? 'attention' : status}`}
                      className={`${styles.taskCard} ${status === 'failed' && value ? styles.needsAttention : ''}`}
                    >
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Icon aria-hidden="true" className="size-4" />
                        {label}
                      </span>
                      <strong
                        className={`${styles.taskValue} ${status === 'failed' && value ? 'text-destructive' : ''}`}
                      >
                        {number(value)}
                      </strong>
                      <small className="text-xs text-muted-foreground">{note}</small>
                    </Link>
                  ))}
                </div>
                {tasks.items.length ? (
                  <ul className="mt-4 divide-y border-t" aria-label="任务明细">
                    {tasks.items.map((item) => (
                      <li
                        key={`${item.id}:${item.purpose}`}
                        className="flex items-center gap-2.5 py-3"
                      >
                        <span className="grid w-6 shrink-0 place-items-center text-muted-foreground">
                          {item.failed ? (
                            <CircleAlert aria-hidden="true" className="size-4" />
                          ) : (
                            <Activity aria-hidden="true" className="size-4" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm wrap-anywhere">
                            {item.title} · {item.purpose}
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {[
                              item.failed ? `${item.failed} 项失败` : null,
                              item.running ? `${item.running} 项生成中` : null,
                              item.pending ? `${item.pending} 项排队` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>
                        </div>
                        <Badge variant="status">
                          <BadgeDot
                            tone={item.failed ? 'warning' : item.running ? 'accent' : 'neutral'}
                            active={!item.failed && Boolean(item.running || item.pending)}
                          />
                          <BadgeLabel>
                            {item.failed ? '需要处理' : item.running ? '进行中' : '排队中'}
                          </BadgeLabel>
                        </Badge>
                        <Button
                          variant="link"
                          render={<Link href={`/dashboard/tasks?batch=${item.id}`} />}
                        >
                          查看
                          <ArrowRight aria-hidden="true" data-icon="inline-end" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty>暂无需要处理的生成任务</Empty>
                )}
                <OverviewUpdated block={data.tasks} />
              </>
            )}
          </OverviewSection>
        </div>
        <OverviewQualitySection quality={data.quality} feedback={data.feedback} number={number} />
        <div className={styles.detailPair}>
          <OverviewSection
            id="content"
            title="词条内容"
            href="/dashboard/words"
            link="内容管理"
            description="草稿与审核"
          >
            {!stock ? (
              <OverviewError />
            ) : (
              <>
                <div className={styles.taskSummary}>
                  <SlidingHighlight className={styles.taskHighlight} />
                  {[
                    ['基础词条', stock.words, '', '词条库'],
                    ['草稿版本', stock.drafts, null, '待编辑内容'],
                    ['待审核版本', stock.review, '?tab=review', '等待人工审核'],
                  ].map(([label, value, suffix, note]) => {
                    const content = (
                      <>
                        <span className="text-xs text-muted-foreground">{label}</span>
                        <strong className={styles.taskValue}>{number(Number(value))}</strong>
                        <small className="text-xs text-muted-foreground">{note}</small>
                      </>
                    )
                    return suffix === null ? (
                      <div key={label} className={styles.taskCard}>
                        {content}
                      </div>
                    ) : (
                      <Link
                        key={label}
                        data-highlight-item=""
                        href={`/dashboard/words${suffix}`}
                        className={styles.taskCard}
                      >
                        {content}
                      </Link>
                    )
                  })}
                </div>
                <OverviewUpdated block={data.stock} />
              </>
            )}
          </OverviewSection>
          <OverviewSection
            id="publishing"
            title="词本发布"
            href="/dashboard/wordbooks"
            link="全部词本"
            description={
              publish
                ? `${stock?.published ?? '—'} 本当前生效 · ${publish.total} 本有待发布变更`
                : undefined
            }
          >
            {!publish ? (
              <OverviewError />
            ) : (
              <>
                {publish.items.length ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>词本 / 当前版本</TableHead>
                        <TableHead className="text-right">新增</TableHead>
                        <TableHead className="text-right">更新</TableHead>
                        <TableHead className="text-right">移除</TableHead>
                        <TableHead className="text-right">
                          <span className="sr-only">查看</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {publish.items.map((row) => (
                        <TableRow key={row.id}>
                          <TableCell>
                            <Link
                              href={`/dashboard/wordbooks/${row.id}`}
                              className="flex items-center gap-2.5"
                            >
                              <WordbookCoverImage
                                cover={getWordbookCoverPreset(row.coverPresetKey)}
                                className="w-[28px]"
                              />
                              <div>
                                <span className="font-medium">{row.name}</span>
                                <p className="text-xs text-muted-foreground">
                                  {row.purpose} ·{' '}
                                  {row.version === null ? '尚未发布' : `v${row.version}`}
                                </p>
                              </div>
                            </Link>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{row.add}</TableCell>
                          <TableCell className="text-right tabular-nums">{row.update}</TableCell>
                          <TableCell
                            className={`text-right tabular-nums ${row.remove ? 'text-warning' : 'text-muted-foreground'}`}
                          >
                            {row.remove || '—'}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="link"
                              render={<Link href={`/dashboard/wordbooks/${row.id}`} />}
                            >
                              查看
                              <ChevronRight aria-hidden="true" data-icon="inline-end" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <Empty>暂无待发布变更</Empty>
                )}
                <OverviewUpdated block={data.publishing} />
              </>
            )}
          </OverviewSection>
        </div>
      </div>
    </div>
  )
}
