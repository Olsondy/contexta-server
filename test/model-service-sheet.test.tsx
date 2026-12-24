import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  ModelServiceSaveConfirmation,
  ModelServiceSheet,
} from '@/components/agent/model-service-sheet'

vi.mock('@/app/dashboard/(protected)/settings/generation/actions', () => ({}))
vi.mock('@/components/ui/sheet', () => {
  const Children = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    Sheet: Children,
    SheetContent: Children,
    SheetDescription: Children,
    SheetFooter: Children,
    SheetHeader: Children,
    SheetTitle: Children,
  }
})
vi.mock('@/components/ui/alert-dialog', () => {
  const Children = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    AlertDialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? <div role="alertdialog">{children}</div> : null,
    AlertDialogCancel: Children,
    AlertDialogContent: Children,
    AlertDialogDescription: Children,
    AlertDialogFooter: Children,
    AlertDialogHeader: Children,
    AlertDialogTitle: Children,
  }
})

const relay = {
  id: '00000000-0000-4000-8000-000000000001',
  displayName: 'subapi',
  protocol: 'openai-responses',
  baseUrl: 'https://relay.example/v1',
  allowedEnvironments: ['local', 'staging'],
  apiKeyHint: 'abcd',
  subscriptionVendor: undefined,
} as unknown as Parameters<typeof ModelServiceSheet>[0]['provider']

function tab(html: string, label: string) {
  const parts = html.split('<button')
  return (
    parts.find(
      (part) => part.includes('role="tab"') && part.split('</button>')[0]?.includes(label),
    ) ?? ''
  )
}

function render(props: Partial<Parameters<typeof ModelServiceSheet>[0]> = {}) {
  return renderToStaticMarkup(
    <ModelServiceSheet
      open
      onOpenChange={vi.fn()}
      environment="local"
      initialChoice="openai-compatible"
      canWrite
      pending={false}
      run={vi.fn()}
      {...props}
    />,
  )
}

describe('model service sheet', () => {
  it('lays out a new API provider as in the reference: protocol, checks, key, models, then environments', () => {
    const html = render()
    const order = [
      '名称',
      'OpenAI 兼容',
      'OpenAI Responses',
      'Anthropic 兼容',
      'id="model-service-base-url"',
      '检测协议',
      '试用的模型',
      '逐个检测已选模型',
      'API 密钥',
      '模型 ID，逗号分隔',
      '获取模型',
      '测试模型',
      '可用环境',
    ].map((text) => html.indexOf(text))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(html).not.toContain('图标')
    // Subscriptions sit behind their own tab, so the API protocols list only API protocols.
    expect(html).not.toContain('Antigravity')
  })

  it('turns a subscription choice into a Bridge connection with a token and no typed models', () => {
    const html = render({ initialChoice: 'agy' })
    expect(tab(html, '订阅')).toContain('aria-selected="true"')
    expect(tab(html, 'Antigravity')).toContain('aria-selected="true"')
    expect(html).toContain('厂商')
    expect(html).not.toContain('Codex 订阅')
    expect(html).not.toContain('OpenAI 兼容')
    expect(html).toContain('value="http://127.0.0.1:3104"')
    expect(html).toContain('访问令牌')
    expect(html).toContain('检测连接')
    expect(html).not.toContain('检测协议')
    expect(html).not.toContain('模型 ID，逗号分隔')
  })

  it('starts a subscription at the Bridge limit and keeps the saved limit while editing', () => {
    const limit = (html: string) =>
      html.match(/<input[^>]*id="model-service-concurrency"[^>]*>/u)?.[0]
    expect(limit(render())).toContain('value="4"')
    expect(limit(render({ initialChoice: 'codex' }))).toContain('value="1"')
    const saved = {
      ...relay,
      protocol: 'cli-bridge',
      subscriptionVendor: 'codex',
      maxConcurrentCalls: 3,
    } as typeof relay
    expect(limit(render({ provider: saved }))).toContain('value="3"')
  })

  it('edits a saved provider in the same drawer, keeping its key and models', () => {
    const html = render({
      provider: relay,
      registeredModels: [{ supplierModelId: 'model-a', modelVersionId: 'mv-1' }],
    })
    expect(html).toContain('编辑模型供应商')
    expect(tab(html, 'OpenAI Responses')).toContain('aria-selected="true"')
    expect(html).toContain('留空保留现有API 密钥 ····abcd')
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*model-a/u)
    // An API provider cannot switch to a subscription while editing.
    expect(tab(html, '订阅')).toContain('aria-disabled="true"')
    expect(tab(html, 'Anthropic 兼容')).toContain('aria-disabled="false"')
  })

  it.each([
    [{ unverified: true, checkFailed: false, removedCount: 0 }, '尚未检测连接，仍要保存？'],
    [{ unverified: true, checkFailed: true, removedCount: 2 }, '连接检测未通过，仍要保存？'],
    [{ unverified: false, checkFailed: false, removedCount: 2 }, '移除 2 个模型？'],
  ])('asks before saving an unverified connection or removing models', (state, title) => {
    const html = renderToStaticMarkup(
      <ModelServiceSaveConfirmation open {...state} onCancel={vi.fn()} onConfirm={vi.fn()} />,
    )
    expect(html).toContain(title)
    expect(html).toContain('返回修改')
    if (state.removedCount) expect(html).toContain('已创建任务和历史调用保留')
  })
})
