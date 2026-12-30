'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Fragment } from 'react'
import {
  type AdminDestination,
  adminDestinations,
  adminNavigationGroups,
} from '@/components/admin-destinations'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { exportHistoryPath } from '@/modules/content-transfer/contracts'
import { importHistoryPath } from '@/modules/content-transfer/import-contracts'

export interface AdminBreadcrumbItem {
  label: string
  href?: string
}

/** Detail pages under a menu destination, labelled by the destination id. */
const detailLabels: Record<string, string> = {
  words: '词条详情',
  wordbooks: '词本详情',
}

/** Routes outside the menu that still render a page of their own. */
const legacyRoutes = [
  { prefix: '/dashboard/questions', destinationId: 'words', detailLabel: '词条题目' },
]

/** Pages reached outside the menu (command panel, permission guard). */
const standaloneLabels: Record<string, string> = {
  '/dashboard/lookup': '按 ID 查找',
  '/dashboard/forbidden': '访问受限',
}

const menuDestinations = adminDestinations.filter((item) => !item.parent)

function groupLabel(destination: AdminDestination) {
  return adminNavigationGroups.find((group) => group.id === destination.group)?.label ?? null
}

function isWithin(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`)
}

/** The deepest menu destination containing the path; the overview only matches itself. */
function findMenuDestination(pathname: string) {
  return menuDestinations
    .filter((item) =>
      item.href === '/dashboard' ? pathname === item.href : isWithin(pathname, item.href),
    )
    .sort((left, right) => right.href.length - left.href.length)[0]
}

function menuCrumbs(
  destination: AdminDestination,
  detailLabel: string | null,
): AdminBreadcrumbItem[] {
  const group = groupLabel(destination)
  return [
    ...(group ? [{ label: group }] : []),
    detailLabel
      ? { label: destination.label, href: destination.href }
      : { label: destination.label },
    ...(detailLabel ? [{ label: detailLabel }] : []),
  ]
}

/**
 * 解析管理端路径对应的面包屑：菜单分组 / 栏目 / 详情，名称全部来自侧栏目的地注册表。
 * 分组没有独立页面，不提供链接。导出供单元测试与外部组合调用。
 */
export function resolveAdminBreadcrumbs(pathname: string): AdminBreadcrumbItem[] {
  const normalized = pathname.replace(/\/+$/, '') || '/dashboard'

  if (isWithin(normalized, exportHistoryPath)) {
    const destination = menuDestinations.find((item) => item.id === 'wordbooks')
    if (destination) {
      const onHistory = normalized === exportHistoryPath
      return [
        ...menuCrumbs(destination, '内容导出').slice(0, -1),
        { label: '内容导出', href: onHistory ? undefined : exportHistoryPath },
        ...(onHistory ? [] : [{ label: normalized.endsWith('/new') ? '新建导出' : '导出详情' }]),
      ]
    }
  }

  if (isWithin(normalized, importHistoryPath)) {
    const destination = menuDestinations.find((item) => item.id === 'wordbooks')
    if (destination) {
      const onHistory = normalized === importHistoryPath
      return [
        ...menuCrumbs(destination, '内容导入').slice(0, -1),
        { label: '内容导入', href: onHistory ? undefined : importHistoryPath },
        ...(onHistory
          ? []
          : [
              {
                label: normalized.endsWith('/new')
                  ? '导入内容包'
                  : normalized.endsWith('/run')
                    ? '导入结果'
                    : '导入详情',
              },
            ]),
      ]
    }
  }

  const legacy = legacyRoutes.find((route) => isWithin(normalized, route.prefix))
  if (legacy) {
    const destination = menuDestinations.find((item) => item.id === legacy.destinationId)
    if (destination) {
      return menuCrumbs(destination, normalized === legacy.prefix ? null : legacy.detailLabel)
    }
  }

  const destination = findMenuDestination(normalized)
  if (destination) {
    const isDetail = normalized !== destination.href
    return menuCrumbs(destination, isDetail ? (detailLabels[destination.id] ?? '详情') : null)
  }

  const standalone = standaloneLabels[normalized]
  if (standalone) return [{ label: standalone }]

  // 未知路径：按路径段解码作为后备标签
  const segments = normalized
    .replace(/^\/dashboard\/?/, '')
    .split('/')
    .filter(Boolean)
  return segments.map((segment, index) => ({
    label: decodeURIComponent(segment),
    href:
      index === segments.length - 1
        ? undefined
        : `/dashboard/${segments.slice(0, index + 1).join('/')}`,
  }))
}

/** 管理端页头面包屑导航组件 */
export function AdminBreadcrumb() {
  const pathname = usePathname()
  const crumbs = resolveAdminBreadcrumbs(pathname)

  return (
    <Breadcrumb className="min-w-0 overflow-x-auto py-1">
      <BreadcrumbList variant="header">
        {crumbs.map((crumb, index) => {
          const isLast = index === crumbs.length - 1
          const key = `${crumb.href ?? crumb.label}-${index}`

          return (
            <Fragment key={key}>
              {index > 0 ? <BreadcrumbSeparator>/</BreadcrumbSeparator> : null}
              <BreadcrumbItem>
                {isLast || !crumb.href ? (
                  <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link href={crumb.href} />}>{crumb.label}</BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          )
        })}
      </BreadcrumbList>
    </Breadcrumb>
  )
}
