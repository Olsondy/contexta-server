import {
  Activity,
  AudioLines,
  Award,
  BookOpenText,
  Bot,
  Boxes,
  ClipboardCheck,
  ClipboardPenLine,
  FileClock,
  Gift,
  LayoutDashboard,
  LibraryBig,
  LibrarySquare,
  ListChecks,
  type LucideIcon,
  PawPrint,
  ScrollText,
  Settings2,
  SlidersHorizontal,
  Store,
  TicketCheck,
  TrendingUp,
  UsersRound,
} from 'lucide-react'
import { z } from 'zod'
import type { AdminPermissionRequest, AdminRole } from '@/modules/auth/roles'
import { hasAdminPermission } from '@/modules/auth/roles'

/** Sidebar groups, in display order. The overview group has no visible label. */
export const adminNavigationGroups = [
  { id: 'overview', label: null },
  { id: 'content', label: '资产' },
  { id: 'operations', label: '创作' },
  { id: 'accounts', label: '账户' },
  { id: 'settings', label: '系统' },
] as const

export type AdminNavigationGroupId = (typeof adminNavigationGroups)[number]['id']

export type AdminDestination = {
  id: string
  label: string
  href: string
  icon: LucideIcon
  group: AdminNavigationGroupId
  /** Set for second-level sections and tabs; they appear in search, not in the sidebar. */
  parent?: string
  keywords: readonly string[]
  permission?: AdminPermissionRequest
}

const generationRead: AdminPermissionRequest = { generationConfig: ['read'] }
const parametersRead: AdminPermissionRequest = {
  rewardRule: ['read'],
  buddyCatalog: ['read'],
  badgeCatalog: ['read'],
}

/**
 * Every admin destination with a stable URL (ADR 0054). The sidebar and the command panel both
 * read this list, so names and permissions are declared once.
 */
export const adminDestinations: readonly AdminDestination[] = [
  {
    id: 'overview',
    label: '运营概览',
    href: '/dashboard',
    icon: LayoutDashboard,
    group: 'overview',
    keywords: ['首页', '概览', 'dashboard'],
  },
  {
    id: 'word-library',
    label: '词条管理',
    href: '/dashboard/word-library',
    icon: LibraryBig,
    group: 'content',
    keywords: ['基础词条', '单词', '词形', 'word', 'registry'],
    permission: { content: ['read'] },
  },
  {
    id: 'words',
    label: '内容管理',
    href: '/dashboard/words',
    icon: BookOpenText,
    group: 'content',
    keywords: ['单词', '词汇', 'word'],
  },
  {
    id: 'words-review',
    label: '审核队列',
    href: '/dashboard/words?tab=review',
    icon: ClipboardCheck,
    group: 'content',
    parent: '内容管理',
    keywords: ['审核', '批准', '待审', '待审核', '词条审核', 'review'],
  },
  {
    id: 'wordbooks',
    label: '词本管理',
    href: '/dashboard/wordbooks',
    icon: LibrarySquare,
    group: 'content',
    keywords: ['单词本', '词书', '封面', '发布', '版本', '回滚', 'wordbook', 'release'],
  },
  {
    id: 'purposes-themes',
    label: '用途主题',
    href: '/dashboard/purposes-themes',
    icon: LibraryBig,
    group: 'content',
    keywords: ['学习用途', '内容主题', '场景', '归档', 'purpose', 'theme'],
  },
  {
    id: 'content-plans',
    label: '内容助手',
    href: '/dashboard/content-plans',
    icon: ClipboardPenLine,
    group: 'operations',
    keywords: ['方案', '对话', '生成', '轨迹', 'agent', 'ai'],
  },
  {
    id: 'tasks',
    label: '任务中心',
    href: '/dashboard/tasks',
    icon: ListChecks,
    group: 'operations',
    keywords: ['批次', '任务', '重试', 'batch', 'job'],
  },
  {
    id: 'learners',
    label: '学员管理',
    href: '/dashboard/learners',
    icon: UsersRound,
    group: 'accounts',
    keywords: ['学习者', '用户', '账户', 'learner'],
    permission: { learner: ['read'] },
  },
  {
    id: 'redemption-codes',
    label: '兑换码',
    href: '/dashboard/redemption-codes',
    icon: TicketCheck,
    group: 'accounts',
    keywords: ['兑换码', '词本权益', '激活码', 'redemption'],
    permission: { learner: ['manage'] },
  },
  {
    id: 'agent-settings',
    label: '助手配置',
    href: '/dashboard/settings/agent',
    icon: Bot,
    group: 'settings',
    keywords: ['提示词', '文案', '澄清', 'prompt', 'agent'],
    permission: { agentCopy: ['read'] },
  },
  {
    id: 'generation',
    label: '模型厂商',
    href: '/dashboard/settings/generation',
    icon: SlidersHorizontal,
    group: 'settings',
    keywords: ['模型', 'llm', 'model', '模型服务'],
    permission: generationRead,
  },
  {
    id: 'generation-overview',
    label: '模型概览',
    parent: '模型厂商',
    icon: TrendingUp,
    href: '/dashboard/settings/generation?section=overview',
    group: 'settings',
    keywords: ['产出', '费用', '统计', '音频'],
    permission: generationRead,
  },
  {
    id: 'generation-catalog',
    label: '文生模型',
    parent: '模型厂商',
    href: '/dashboard/settings/generation?section=catalog',
    icon: Boxes,
    group: 'settings',
    keywords: ['供应商', '模型供应商', '密钥', 'api key', 'provider', '单价'],
    permission: generationRead,
  },
  {
    id: 'generation-tts',
    label: '语音模型',
    parent: '模型厂商',
    href: '/dashboard/settings/generation?section=tts',
    icon: AudioLines,
    group: 'settings',
    keywords: ['语音', '语音服务', '音色', '音频', 'tts'],
    permission: generationRead,
  },
  {
    id: 'generation-calls',
    label: '调用记录',
    parent: '模型厂商',
    href: '/dashboard/settings/generation?section=calls',
    icon: Activity,
    group: 'settings',
    keywords: ['调用', '费用', '超时', 'token'],
    permission: generationRead,
  },
  {
    id: 'generation-changes',
    label: '配置记录',
    parent: '模型厂商',
    href: '/dashboard/settings/generation?section=changes',
    icon: FileClock,
    group: 'settings',
    keywords: ['变更', '配置'],
    permission: generationRead,
  },
  {
    id: 'parameters',
    label: '业务配置',
    href: '/dashboard/settings/parameters',
    icon: Settings2,
    group: 'settings',
    keywords: ['参数', '奖励', '参数管理'],
    permission: parametersRead,
  },
  {
    id: 'parameters-global',
    label: '全局规则',
    parent: '业务配置 / 奖励规则',
    href: '/dashboard/settings/parameters?section=rewards&tab=global',
    icon: Gift,
    group: 'settings',
    keywords: ['奖励', '积分', '每日目标', '重复练习'],
    permission: parametersRead,
  },
  {
    id: 'parameters-question',
    label: '题型 XP',
    parent: '业务配置 / 奖励规则',
    href: '/dashboard/settings/parameters?section=rewards&tab=question',
    icon: Gift,
    group: 'settings',
    keywords: ['xp', '经验', '题型', '单选', '判断'],
    permission: parametersRead,
  },
  {
    id: 'parameters-levels',
    label: '账户等级',
    parent: '业务配置 / 奖励规则',
    href: '/dashboard/settings/parameters?section=rewards&tab=levels',
    icon: TrendingUp,
    group: 'settings',
    keywords: ['等级', '升级', '门槛', 'level'],
    permission: parametersRead,
  },
  {
    id: 'parameters-buddies',
    label: '伙伴定义',
    parent: '业务配置',
    href: '/dashboard/settings/parameters?section=buddies',
    icon: PawPrint,
    group: 'settings',
    keywords: ['伙伴', '形态', '进阶', '价格', 'buddy'],
    permission: parametersRead,
  },
  {
    id: 'parameters-daily-goals',
    label: '每日目标',
    parent: '业务配置',
    href: '/dashboard/settings/parameters?section=daily-goals',
    icon: Gift,
    group: 'settings',
    keywords: ['目标', '套组', '问答', '映射'],
    permission: parametersRead,
  },
  {
    id: 'parameters-store',
    label: '商品参数',
    parent: '业务配置',
    href: '/dashboard/settings/parameters?section=store',
    icon: Store,
    group: 'settings',
    keywords: ['会员', '价格', '上架', '下架', 'store'],
    permission: parametersRead,
  },
  {
    id: 'parameters-system',
    label: '系统参数',
    parent: '业务配置',
    href: '/dashboard/settings/parameters?section=system',
    icon: Settings2,
    group: 'settings',
    keywords: ['业务时区', '时区', 'timezone'],
    permission: parametersRead,
  },
  {
    id: 'parameters-badges',
    label: '勋章定义',
    parent: '业务配置',
    href: '/dashboard/settings/parameters?section=badges',
    icon: Award,
    group: 'settings',
    keywords: ['勋章', '图片', '获得条件', '等级', 'badge', 'medal'],
    permission: parametersRead,
  },
  {
    id: 'audit',
    label: '审计日志',
    href: '/dashboard/settings/audit',
    icon: ScrollText,
    group: 'settings',
    keywords: ['审计', '日志', '操作记录', 'audit'],
    permission: { audit: ['read'] },
  },
]

function canOpen(role: AdminRole, destination: AdminDestination) {
  return !destination.permission || hasAdminPermission(role, destination.permission)
}

/** Top-level destinations the role may open, in sidebar order. */
export function adminSidebarDestinations(role: AdminRole) {
  return adminDestinations.filter((item) => !item.parent && canOpen(role, item))
}

const uuid = z.uuid()

export type AdminDestinationSearch = {
  destinations: AdminDestination[]
  /** The trimmed query when it is a complete UUID; only then is ID lookup worth asking. */
  objectId: string | null
}

function normalize(value: string) {
  return value.trim().toLocaleLowerCase('zh-CN').replace(/\s+/gu, ' ')
}

/** Lower is better; null means no match. Every whitespace-separated term must match. */
function rank(destination: AdminDestination, query: string): number | null {
  const label = normalize(destination.label)
  if (label === query) return 0
  if (label.startsWith(query)) return 1
  if (label.includes(query)) return 2
  const haystack = [destination.label, destination.parent ?? '', ...destination.keywords]
    .map(normalize)
    .join('\n')
  return query.split(' ').every((term) => haystack.includes(term)) ? 3 : null
}

/** Destinations matching the command panel query (ADR 0054), filtered by the role. */
export function searchAdminDestinations(rawQuery: string, role: AdminRole): AdminDestinationSearch {
  const trimmed = rawQuery.trim()
  const objectId = uuid.safeParse(trimmed).success ? trimmed : null
  const query = normalize(rawQuery)
  if (!query) return { destinations: adminSidebarDestinations(role), objectId }
  const destinations = adminDestinations
    .flatMap((destination, index) => {
      const score = canOpen(role, destination) ? rank(destination, query) : null
      return score === null ? [] : [{ destination, score, index }]
    })
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map((entry) => entry.destination)
  return { destinations, objectId }
}
