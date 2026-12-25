'use client'

import { Award, Gift, PawPrint, Settings2, Store, Target } from 'lucide-react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AccountLevelSettings } from '@/components/account-level-settings'
import type { ProgressionSettings } from '@/components/account-level-settings-state'
import { BadgeSettings } from '@/components/badge-settings'
import { BuddySettings } from '@/components/buddy-settings'
import { DailyGoalSettings } from '@/components/daily-goal-settings'
import { QuestionXpMatrix, RewardRuleSettings } from '@/components/reward-rule-settings'
import { StoreMembershipSettings, StoreTierSettings } from '@/components/store-settings'
import { SystemParameterSettings } from '@/components/system-parameter-settings'
import { SlidingHighlight } from '@/components/ui/sliding-highlight'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import type { AdminBadgeDefinition } from '@/modules/learning-rewards/admin-badge-service'
import type { listBuddyCatalog } from '@/modules/learning-rewards/admin-buddy-service'
import type { GoalConfiguration } from '@/modules/learning-rewards/admin-goal-service'
import type { listRewardRules } from '@/modules/learning-rewards/admin-rule-service'
import type { StoreSettings } from '@/modules/purchases/store-settings'
import type { StorageRoutingConfiguration } from '@/modules/system-parameters/service'

const sections = [
  { id: 'rewards', label: '奖励规则', icon: Gift },
  { id: 'buddies', label: '伙伴定义', icon: PawPrint },
  { id: 'badges', label: '勋章定义', icon: Award },
  { id: 'daily-goals', label: '每日目标', icon: Target },
  { id: 'store', label: '商品参数', icon: Store },
  { id: 'system', label: '系统参数', icon: Settings2 },
] as const

import type { AccentVoiceSettings } from '@/modules/system-parameters/registry'

export function ParameterSettingsWorkbench({
  rules,
  settings,
  buddies,
  badges,
  goals,
  timeZone,
  systemParameters,
  trialWordCount,
  storageRouting,
  accentVoiceSettings,
  store,
}: {
  store?: StoreSettings
  timeZone: string
  systemParameters: { value: number; revision: number | null }
  trialWordCount?: { value: number; revision: number | null }
  accentVoiceSettings?: AccentVoiceSettings
  storageRouting?: StorageRoutingConfiguration & { revision: number | null }
  goals: GoalConfiguration
  rules: Awaited<ReturnType<typeof listRewardRules>>
  badges: AdminBadgeDefinition[]
  settings: ProgressionSettings
  buddies: Awaited<ReturnType<typeof listBuddyCatalog>>
}) {
  const params = useSearchParams()
  const section = sections.find((item) => item.id === params.get('section'))?.id ?? 'rewards'
  const tab =
    ['global', 'question', 'levels'].find((value) => value === params.get('tab')) ?? 'global'
  const systemTab = params.get('systemTab') === 'editable' ? 'editable' : 'readonly'
  const updateView = (values: Record<string, string>) => {
    const query = new URLSearchParams(window.location.search)
    query.delete('levelPage')
    query.delete('questionType')
    for (const [key, value] of Object.entries(values)) query.set(key, value)
    // All sections share one server snapshot. Native history retains local drafts across views.
    window.history.replaceState(null, '', `/dashboard/settings/parameters?${query}`)
  }

  return (
    <div
      data-slot="admin-page"
      data-layout="workspace"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card lg:flex-row"
    >
      <h1 className="sr-only">业务配置</h1>
      <aside className="shrink-0 border-b bg-card p-3 lg:w-60 lg:border-r lg:border-b-0">
        <nav
          className="relative isolate grid grid-cols-2 gap-1 lg:grid-cols-1"
          aria-label="业务配置分区"
        >
          <SlidingHighlight className="rounded-lg" />
          {sections.map(({ id, label, icon: Icon }) => (
            <Link
              key={id}
              data-highlight-item=""
              aria-current={section === id ? 'page' : undefined}
              className={cn(
                'flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-sm outline-none hover:text-accent-muted-foreground active:bg-accent-muted active:text-accent-muted-foreground focus-visible:ring-3 focus-visible:ring-ring/50',
                section === id && 'bg-accent-muted font-medium text-accent-muted-foreground',
              )}
              href={`/dashboard/settings/parameters?${new URLSearchParams({ ...Object.fromEntries(params), section: id })}`}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                event.preventDefault()
                updateView({ section: id })
              }}
            >
              <Icon className="size-4" />
              {label}
            </Link>
          ))}
        </nav>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <h2 className="sr-only">{sections.find((item) => item.id === section)?.label}</h2>
        {section === 'buddies' ? (
          <header className="shrink-0 border-b bg-card px-[16px] py-[12px]">
            <p className="text-sm text-muted-foreground">
              {buddies.length} 个伙伴 ·{' '}
              {buddies.filter((item) => item.acquisition === 'redeem').length} 个积分兑换
            </p>
          </header>
        ) : null}
        <div className={cn('min-h-0 flex-1 flex-col', section === 'rewards' ? 'flex' : 'hidden')}>
          <Tabs
            value={tab}
            onValueChange={(value) => updateView({ tab: String(value) })}
            className="min-h-0 flex-1 gap-0 overflow-hidden"
          >
            <div className="shrink-0 overflow-x-auto border-b px-[16px] py-[12px]">
              <TabsList
                variant="line"
                motion="slide"
                aria-label="奖励规则分类"
                className="gap-4 px-0"
              >
                <TabsTrigger value="global">全局规则</TabsTrigger>
                <TabsTrigger value="question">题型 XP</TabsTrigger>
                <TabsTrigger value="levels">账户等级</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="global" motion="slide" className="min-h-0 overflow-y-auto p-[16px]">
              <RewardRuleSettings rules={rules} />
            </TabsContent>
            <TabsContent
              value="question"
              motion="slide"
              className="min-h-0 overflow-y-auto p-[16px]"
            >
              <QuestionXpMatrix rules={rules} />
            </TabsContent>
            <TabsContent
              value="levels"
              motion="slide"
              keepMounted
              className="min-h-0 overflow-hidden"
            >
              <AccountLevelSettings
                settings={settings}
                active={section === 'rewards' && tab === 'levels'}
                onReveal={() =>
                  updateView({
                    section: 'rewards',
                    tab: 'levels',
                  })
                }
              />
            </TabsContent>
          </Tabs>
        </div>
        <div
          className={cn('min-h-0 flex-1 flex-col', section === 'daily-goals' ? 'flex' : 'hidden')}
        >
          <DailyGoalSettings config={goals} />
        </div>
        {section === 'badges' ? <BadgeSettings items={badges} /> : null}
        {section === 'store' && store ? (
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-[16px]">
            <StoreMembershipSettings store={store} />
            <StoreTierSettings store={store} />
          </div>
        ) : null}
        {section === 'system' ? (
          <Tabs
            value={systemTab}
            onValueChange={(value) => updateView({ systemTab: String(value) })}
            className="min-h-0 flex-1 gap-0 overflow-hidden"
          >
            <div className="shrink-0 overflow-x-auto border-b px-[16px] py-[12px]">
              <TabsList
                variant="line"
                motion="slide"
                aria-label="系统参数分类"
                className="gap-4 px-0"
              >
                <TabsTrigger value="readonly">固定参数</TabsTrigger>
                <TabsTrigger value="editable">可配置参数</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent
              value="readonly"
              motion="slide"
              className="min-h-0 overflow-y-auto p-[16px]"
            >
              <div className="overflow-hidden rounded-lg border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>参数</TableHead>
                      <TableHead>当前值</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    <TableRow>
                      <TableCell className="font-medium">业务时区</TableCell>
                      <TableCell>{timeZone}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            </TabsContent>
            <TabsContent
              value="editable"
              motion="slide"
              className="min-h-0 overflow-y-auto p-[16px]"
            >
              <SystemParameterSettings
                parameter={systemParameters}
                trialWordCount={trialWordCount}
                storageRouting={storageRouting}
                accentVoiceSettings={accentVoiceSettings}
              />
            </TabsContent>
          </Tabs>
        ) : null}
        {section === 'buddies' ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-[16px]">
            <BuddySettings items={buddies} />
          </div>
        ) : null}
      </div>
    </div>
  )
}
