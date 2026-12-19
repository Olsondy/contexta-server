import Link from 'next/link'
import { PurposeChart, TrendChart } from '@/components/overview/charts'
import { OverviewNumber, OverviewRange } from '@/components/overview/controls'
import { OverviewError, OverviewUpdated } from '@/components/overview/dashboard'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { businessDate } from '@/lib/business-calendar'
import type { DateRange } from '@/modules/operational-overview/contracts'
import type { ModelOverviewResult } from '@/modules/operational-overview/service'
import styles from './overview.module.css'

export function ModelOverviewPanel({
  data,
  range,
  error,
}: {
  data: ModelOverviewResult
  range: DateRange
  error?: string
}) {
  const period = data.period.status === 'ready' ? data.period.data : null
  const total = data.totals.status === 'ready' ? data.totals.data.modelVersions : undefined
  const audio = data.audio.status === 'ready' ? data.audio.data : null
  const callsHref = `/dashboard/settings/generation?section=calls&from=${encodeURIComponent(range.start.toISOString())}&to=${encodeURIComponent(new Date(range.end.getTime() - 1).toISOString())}`
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">{range.timeZone}</span>
        <OverviewRange from={range.from} to={range.to} today={businessDate(new Date())} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className={styles.modelMetrics}>
        {[
          ['累计产出版本', total, '累计生成'],
          ['模型调用', period?.calls, '所选日期内'],
          [
            '调用失败率',
            period && period.failed + period.succeeded
              ? `${((period.failed / (period.failed + period.succeeded)) * 100).toFixed(1)}%`
              : undefined,
            '成功与失败的调用',
          ],
          [
            '总 Token',
            period && !period.missingTokens ? period.inputTokens + period.outputTokens : undefined,
            '输入与输出之和',
          ],
        ].map(([label, value, note]) => (
          <div key={label} className={styles.modelMetric}>
            <p className="text-sm text-muted-foreground">{label}</p>
            <strong className={styles.modelValue}>
              {typeof value === 'number' ? <OverviewNumber value={value} /> : (value ?? '—')}
            </strong>
            <small className="text-xs text-muted-foreground">{note}</small>
          </div>
        ))}
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="w-fit cursor-pointer">数据更新时间</summary>
        <OverviewUpdated block={data.totals} label="累计产出更新于" />
        <OverviewUpdated block={data.period} label="期间用量更新于" />
      </details>
      {data.totals.status === 'error' && <OverviewError />}
      {!period ? (
        <OverviewError />
      ) : (
        <>
          <div className={styles.modelCharts}>
            {(['production', 'purpose'] as const).map((kind) => (
              <section key={kind} className={styles.trend}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className={styles.sectionTitle}>
                    {kind === 'production' ? '每日模型产出' : '学习用途分布'}
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {range.from} — {range.to}
                  </span>
                </div>
                <div className={styles.learningTotals}>
                  <div>
                    <strong className={styles.learningValue}>
                      <OverviewNumber value={period.versions} />
                    </strong>
                    <span className="text-xs text-muted-foreground">期间生成版本</span>
                  </div>
                </div>
                {period.versions ? (
                  kind === 'production' ? (
                    <TrendChart points={period.points} kind="production" />
                  ) : (
                    <PurposeChart points={period.purposes} />
                  )
                ) : (
                  <p className="grid h-[240px] place-items-center text-sm text-muted-foreground">
                    所选日期暂无生成内容
                  </p>
                )}
                <details className="mt-3 text-sm">
                  <summary className="w-fit cursor-pointer text-muted-foreground">
                    {kind === 'production' ? '查看逐日数据' : '查看构成数据'}
                  </summary>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{kind === 'production' ? '日期' : '学习用途'}</TableHead>
                        <TableHead className="text-right">生成版本</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(kind === 'production'
                        ? period.points.map((row) => ({
                            key: row.date,
                            label: row.date,
                            versions: row.versions,
                          }))
                        : period.purposes.map((row) => ({
                            key: row.id,
                            label: row.name,
                            versions: row.versions,
                          }))
                      ).map((row) => (
                        <TableRow key={row.key}>
                          <TableCell className={kind === 'production' ? 'tabular-nums' : undefined}>
                            {row.label}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{row.versions}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </details>
              </section>
            ))}
          </div>
          <section className="space-y-3 border-t pt-5">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-semibold">调用用量与费用</h3>
              <Button variant="link" render={<Link href={callsHref} />}>
                查看调用记录
              </Button>
            </div>
            <Table>
              <TableBody>
                <TableRow>
                  <TableCell>输入 / 输出 Token</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {period.missingTokens
                      ? '—'
                      : `${period.inputTokens.toLocaleString('zh-CN')} / ${period.outputTokens.toLocaleString('zh-CN')}`}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>成功 / 失败</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {period.succeeded} / {period.failed}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableCell>进行中 / 已取消 / 结果未知</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {period.running} / {period.cancelled} / {period.unknown}
                  </TableCell>
                </TableRow>
                {period.costs.map((row) => (
                  <TableRow key={`${row.currency}:${row.source}`}>
                    <TableCell>
                      {row.source === 'estimated' ? '预估费用' : '供应商返回费用'} · {row.currency}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {(row.micros / 1_000_000).toLocaleString('zh-CN', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 6,
                      })}
                    </TableCell>
                  </TableRow>
                ))}
                {!period.costs.length && (
                  <TableRow>
                    <TableCell>费用</TableCell>
                    <TableCell className="text-right">{period.calls ? '—' : '暂无调用'}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
            {(period.missingCost > 0 || period.missingTokens > 0) && (
              <p className="text-sm text-muted-foreground">
                {[
                  period.missingCost ? `${period.missingCost} 次调用未返回费用` : null,
                  period.missingTokens ? `${period.missingTokens} 次调用缺少完整用量` : null,
                ]
                  .filter(Boolean)
                  .join('；')}
              </p>
            )}
            <details className="text-sm text-muted-foreground">
              <summary className="w-fit cursor-pointer">统计说明</summary>
              <p className="mt-2">
                产出按生成的内容版本计数。失败率只计算已经成功或失败的调用。不同币种及预估、供应商返回的费用分别展示。
              </p>
            </details>
            <OverviewUpdated block={data.period} />
          </section>
        </>
      )}
      <section className="space-y-4 border-t pt-5">
        <div className="flex items-center justify-between">
          <div>
            <h3 className={styles.sectionTitle}>音频服务</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              期间提交 {period?.audio.submitted.toLocaleString('zh-CN') ?? '—'} 个音频任务 · 累计{' '}
              {data.totals.status === 'ready'
                ? (data.totals.data.audioTasks?.toLocaleString('zh-CN') ?? '—')
                : '—'}{' '}
              个
            </p>
          </div>
          <Button
            variant="link"
            render={<Link href="/dashboard/settings/generation?section=tts" />}
          >
            语音服务
          </Button>
        </div>
        {audio ? (
          <>
            <div className="grid grid-cols-3 gap-4">
              {(
                [
                  ['排队中', audio.pending, '当前状态'],
                  ['生成中', audio.running, '当前状态'],
                  ['期间失败', period?.audio.failed, '所选日期内'],
                ] as const
              ).map(([label, value, note]) => (
                <div key={label}>
                  <p className="text-xs text-muted-foreground">{label}</p>
                  <strong
                    className={`${styles.taskValue} ${label === '期间失败' && value ? 'text-destructive' : ''}`}
                  >
                    {typeof value === 'number' ? <OverviewNumber value={value} /> : '—'}
                  </strong>
                  <small className="text-xs text-muted-foreground">{note}</small>
                </div>
              ))}
            </div>
            <details className="mt-3 text-xs text-muted-foreground">
              <summary className="w-fit cursor-pointer">数据更新时间</summary>
              <OverviewUpdated block={data.totals} label="累计任务更新于" />
              <OverviewUpdated block={data.period} label="期间任务更新于" />
              <OverviewUpdated block={data.audio} label="当前状态更新于" />
            </details>
          </>
        ) : (
          <OverviewError />
        )}
        <details className="mt-3 text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer">统计说明</summary>
          <p className="mt-2">
            期间失败为所选日期内提交、目前仍失败的音频任务。重新执行成功后，不再计入失败。
          </p>
        </details>
      </section>
    </div>
  )
}
