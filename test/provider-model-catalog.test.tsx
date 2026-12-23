import { cloneElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  defaultProviderAccessType,
  effectiveModelPrice,
  modelPricePerMillion,
  type ProviderAccessType,
  ProviderModelCatalog,
} from '@/components/agent/provider-model-catalog'
import type { ProviderGovernanceWorkbenchDto } from '@/modules/content/generation/governance-service'
import { selectableThinkingModes } from '@/modules/content/generation/thinking-modes'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/app/dashboard/(protected)/settings/generation/actions', () => ({
  archiveProviderAction: vi.fn(),
  checkProviderConnectionAction: vi.fn(),
  removeProviderModelAction: vi.fn(),
  updateProviderAvailabilityAction: vi.fn(),
  updateProviderModelThinkingAction: vi.fn(),
}))

vi.mock('@/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  TooltipTrigger: ({
    render,
    children,
  }: {
    render: ReactElement<{ children: ReactNode }>
    children: ReactNode
  }) => cloneElement(render, undefined, children),
  TooltipContent: ({ children }: { children: ReactNode }) => (
    <aside data-test-tooltip hidden>
      {children}
    </aside>
  ),
}))

const provider: ProviderGovernanceWorkbenchDto['providers'][number] = {
  id: 'provider-1',
  code: 'provider-one',
  version: 1,
  status: 'active',
  displayName: 'Example Gateway',
  protocol: 'openai-compatible',
  baseUrl: 'https://example.invalid/v1',
  maxConcurrentCalls: 4,
  allowedEnvironments: ['local'],
  capabilities: {
    structuredOutput: true,
    toolCalling: true,
    streaming: true,
    cacheTokenCategories: false,
    operations: ['scheme_chat', 'content_generation'],
  },
  apiKeyHint: '1234',
  subscriptionVendor: undefined,
  bridgeMetadata: undefined,
  apiKeyConfigured: true,
  apiKeyUpdatedAt: '2026-10-01T00:00:00Z',
  apiKeyStatusObservedAt: '2026-10-05T00:00:00Z',
  validationStatus: 'passed',
  validationSummary: null,
  validatedAt: null,
  validatedByAdminUserId: null,
  activatedAt: null,
  activatedByAdminUserId: null,
  createdByAdminUserId: 'admin-1',
  createdAt: '2026-10-01T00:00:00Z',
  latestConnection: null,
}
const model: ProviderGovernanceWorkbenchDto['models'][number] = {
  id: 'model-1',
  providerVersionId: provider.id,
  providerCode: provider.code,
  modelCode: 'model-one',
  version: 1,
  status: 'active',
  supplierModelId: 'sample-content-model',
  displayName: 'sample-content-model',
  contextWindowTokens: 128000,
  maxOutputTokens: 8192,
  thinkingMode: 'default',
  capabilities: {
    structuredOutput: true,
    toolCalling: true,
    streaming: true,
    cacheReadTokens: false,
    cacheWriteTokens: false,
  },
  allowedOperations: ['scheme_chat', 'content_generation'],
  allowedEnvironments: ['local'],
  disabledReason: null,
  validationStatus: 'passed',
  validationSummary: null,
  validatedAt: null,
  validatedByAdminUserId: null,
  activatedAt: null,
  activatedByAdminUserId: null,
  createdByAdminUserId: 'admin-1',
  createdAt: '2026-10-01T00:00:00Z',
  availability: null,
}
function price(
  overrides: Partial<ProviderGovernanceWorkbenchDto['prices'][number]> = {},
): ProviderGovernanceWorkbenchDto['prices'][number] {
  return {
    id: 'price-1',
    code: 'price-one',
    version: 1,
    status: 'active',
    providerVersionId: provider.id,
    modelVersionId: model.id,
    currentModelVersionId: model.id,
    currency: 'CNY',
    unitTokens: 1000,
    inputCostMicros: 10000,
    outputCostMicros: 30000,
    cacheReadCostMicros: 0,
    cacheWriteCostMicros: null,
    effectiveAt: '2026-10-01T00:00:00Z',
    source: 'Example quote',
    validationStatus: 'passed',
    activatedAt: null,
    activatedByAdminUserId: null,
    createdByAdminUserId: 'admin-1',
    createdAt: '2026-10-01T00:00:00Z',
    ...overrides,
  }
}
function data(
  overrides: Partial<ProviderGovernanceWorkbenchDto> = {},
): ProviderGovernanceWorkbenchDto {
  return {
    environment: 'local',
    canWrite: true,
    canReadAudit: true,
    providers: [provider],
    models: [model],
    prices: [price()],
    routes: [],
    calls: { items: [], total: 0, page: 1, pageSize: 25 },
    changes: [],
    readiness: { ready: true, blockers: [] },
    ...overrides,
  }
}
const render = (value = data(), accessType = defaultProviderAccessType(value.providers)) =>
  renderToStaticMarkup(
    <ProviderModelCatalog
      accessType={accessType}
      onAccessTypeChange={vi.fn()}
      data={value}
      pending={false}
      run={vi.fn()}
      onEdit={vi.fn()}
      onPrice={vi.fn()}
    />,
  )

describe('model catalog presentation', () => {
  it.each(['subscription', 'api'] as const)(
    'groups and orders the %s suppliers by check time and then by creation time',
    (accessType: ProviderAccessType) => {
      const supplier = (
        label: string,
        protocol: typeof provider.protocol,
        createdAt: string,
        checkedAt?: string,
      ): typeof provider => ({
        ...provider,
        id: label,
        code: label,
        displayName: label,
        protocol,
        createdAt,
        latestConnection: checkedAt
          ? {
              id: `check-${label}`,
              providerVersionId: label,
              modelVersionId: null,
              environment: 'local',
              status: 'passed',
              latencyMs: 0,
              errorCode: null,
              errorMessage: null,
              checkedAt,
              checkedByAdminUserId: 'admin-1',
            }
          : null,
      })
      const suppliers = [
        supplier('Unchecked Old', 'openai-compatible', '2026-10-02T00:00:00Z'),
        supplier('Subscription Unchecked', 'cli-bridge', '2026-10-09T00:00:00Z'),
        supplier('API Older Check', 'anthropic', '2026-10-03T00:00:00Z', '2026-10-06T00:00:00Z'),
        supplier('Unchecked New', 'mock', '2026-10-07T00:00:00Z'),
        supplier(
          'Subscription Checked',
          'cli-bridge',
          '2026-10-02T00:00:00Z',
          '2026-10-08T00:00:00Z',
        ),
        supplier(
          'API Latest Check',
          'openai-responses',
          '2026-10-01T00:00:00Z',
          '2026-10-07T00:00:00Z',
        ),
      ]
      const html = render(data({ providers: suppliers, models: [] }), accessType)
      expect(
        html.match(/<h3[^>]*>(.*?)<\/h3>/gu)?.map((heading) => heading.replace(/<[^>]+>/gu, '')),
      ).toEqual(
        accessType === 'subscription'
          ? ['Subscription Checked', 'Subscription Unchecked']
          : ['API Latest Check', 'API Older Check', 'Unchecked New', 'Unchecked Old'],
      )
      expect(defaultProviderAccessType(suppliers)).toBe('api')
      expect(
        defaultProviderAccessType([
          { ...supplier('Subscription', 'cli-bridge', provider.createdAt) },
        ]),
      ).toBe('subscription')
    },
  )

  it('offers thinking levels only where the model service can carry them out', () => {
    const models = [{ ...model, thinkingMode: 'high' as const }]
    const picker = 'aria-label="sample-content-model 思考等级"'
    const html = (overrides: Partial<typeof provider>, canWrite = true) =>
      render(data({ providers: [{ ...provider, ...overrides }], models, canWrite }))
    for (const overrides of [
      { protocol: 'openai-compatible' },
      { protocol: 'openai-responses' },
      { protocol: 'cli-bridge', subscriptionVendor: 'codex' },
    ] as const)
      expect(html(overrides)).toContain(picker)
    const readOnly = html({}, false)
    expect(readOnly).not.toContain(picker)
    expect(readOnly).toContain('>高<')
    for (const overrides of [
      { protocol: 'cli-bridge', subscriptionVendor: 'agy' },
      { protocol: 'anthropic' },
    ] as const)
      expect(html(overrides)).not.toContain('思考等级')
    expect(selectableThinkingModes('cli-bridge', 'codex')).not.toContain('disabled')
  })

  it('normalizes existing prices to a million-token display, retaining zero and unknown', () => {
    expect(modelPricePerMillion(10000, 1000)).toBe('10')
    expect(modelPricePerMillion(0, 1000)).toBe('0')
    expect(modelPricePerMillion(null, 1000)).toBe('')
    const html = render()
    // The check sits right after the status it refreshes; managing models is the one header button.
    expect(html.indexOf('尚未检查连接')).toBeLessThan(html.indexOf('检查连接</button>'))
    expect(html.indexOf('检查连接</button>')).toBeLessThan(html.indexOf('编辑'))
    expect(html.indexOf('编辑')).toBeLessThan(html.indexOf('的更多操作'))
    expect(html.match(/检查连接<\/button>/g)).toHaveLength(1)
    // Connection settings live in the supplier menu, not in the header.
    expect(html).not.toContain('连接设置')
    // The price cell is the pricing entry; the action column keeps a plain-text delete.
    expect(html).toContain('aria-label="设置 sample-content-model 的单价"')
    expect(html).toContain('aria-label="删除模型 sample-content-model"')
    expect(html).not.toContain('>设置单价<')
    expect(html).toContain('>删除<')
    expect(html).toContain('>操作<')
    expect(html).toContain('¥10.00')
    expect(html).toContain('¥30.00')
    expect(html).toContain('每百万 Token')
  })
  it('uses only active, effective prices from the selected model', () => {
    const active = price()
    const rows = [
      price({ id: 'future', effectiveAt: '2027-01-01T00:00:00Z' }),
      price({ id: 'draft', status: 'draft' }),
      price({ id: 'other', modelVersionId: 'other-model' }),
      active,
    ]
    expect(effectiveModelPrice(rows, model.id, Date.parse('2026-10-05T00:00:00Z'))).toBe(active)
    expect(effectiveModelPrice(rows, 'absent-model')).toBeUndefined()
  })
  it('keeps a last-model empty state actionable through the supplier header, without duplicating buttons', () => {
    const html = render(data({ models: [], prices: [] }))
    expect(html).toContain('供应商连接已保留')
    expect(html).toContain('模型 ID')
    expect(html.match(/编辑/g)).toHaveLength(1)
    const empty = render(data({ providers: [], models: [], prices: [] }))
    expect(empty).toContain('还没有模型供应商')
    expect(empty).not.toContain('编辑')
  })
  it('shows read-only model details without mutation controls', () => {
    const html = render(data({ canWrite: false }))
    expect(html).toContain('查看')
    expect(html).toContain('aria-label="查看 sample-content-model 的单价"')
    expect(html).not.toContain('删除')
    expect(html).not.toContain('编辑')
    expect(html).not.toContain('检查连接</button>')
    expect(html).not.toContain('的更多操作')
  })
  it('shows connection status beside the name and puts diagnostic details in the tooltip', () => {
    const html = render(
      data({
        providers: [
          {
            ...provider,
            bridgeMetadata: {
              engine: 'codex',
              cliVersion: 'codex-cli 1.2.3',
              authMode: 'cli-login',
              upstreamIdentity: 'subscription-account',
            },
            latestConnection: {
              id: 'check-1',
              providerVersionId: provider.id,
              modelVersionId: null,
              environment: 'local',
              status: 'passed',
              latencyMs: 120,
              errorCode: null,
              errorMessage: null,
              checkedByAdminUserId: 'admin-1',
              checkedAt: '2026-10-05T01:00:00Z',
            },
          },
        ],
      }),
    )
    const visible = html.replace(/<aside[^>]*data-test-tooltip[^>]*>.*?<\/aside>/gsu, '')
    expect(visible.indexOf('Example Gateway')).toBeLessThan(visible.indexOf('连接正常'))
    expect(visible.indexOf('连接正常')).toBeLessThan(visible.indexOf('1 个模型'))
    expect(visible.indexOf('重新检查')).toBeLessThan(visible.indexOf('编辑'))
    expect(visible.indexOf('编辑')).toBeLessThan(visible.indexOf('的更多操作'))
    expect(visible.indexOf('的更多操作')).toBeLessThan(visible.indexOf('OpenAI 兼容协议'))
    for (const detail of [
      '检查于 2026-10-05 09:00:00',
      'codex-cli 1.2.3',
      'subscription-account',
    ]) {
      expect(html).toContain(detail)
      expect(visible).not.toContain(detail)
    }
  })

  it.each([
    [{ status: 'available' }, '可用'],
    [{ status: 'unlisted' }, '供应商未提供'],
    [{ status: 'unavailable', reason: '该服务仅限官方客户端，请选择订阅接入' }, '不可用'],
    [null, '尚未检查'],
  ] as const)('renders the availability from the workbench DTO', (availability, label) => {
    const html = render(data({ models: [{ ...model, availability }] }))
    expect(html).toContain('>状态</th>')
    expect(html).toContain(`>${label}<`)
    if (availability?.status === 'unavailable') {
      expect(html).toMatch(
        /<aside[^>]*data-test-tooltip[^>]*>.*?该服务仅限官方客户端，请选择订阅接入.*?<\/aside>/su,
      )
    }
  })

  it('points a supplier that only serves official clients to subscription access', () => {
    const html = render(
      data({
        providers: [
          {
            ...provider,
            latestConnection: {
              id: 'check-2',
              providerVersionId: provider.id,
              modelVersionId: null,
              environment: 'local' as const,
              status: 'failed',
              latencyMs: 300,
              errorCode: 'OFFICIAL_CLIENT_ONLY',
              errorMessage: '该服务仅限官方客户端，请选择订阅接入',
              checkedByAdminUserId: 'admin-1',
              checkedAt: '2026-10-05T01:00:00Z',
            },
          },
        ],
      }),
    )
    expect(html).toContain('仅限官方客户端，请选择订阅接入')
    expect(html).not.toContain('密钥无效')
  })

  it('keeps the subscription logo visible and explains the engine mismatch', () => {
    const message = '所选供应商为 Antigravity，此地址连接的是 Codex。请核对服务地址。'
    const html = render(
      data({
        providers: [
          {
            ...provider,
            displayName: 'Antigravity',
            protocol: 'cli-bridge',
            subscriptionVendor: 'agy',
            latestConnection: {
              id: 'check-mismatch',
              providerVersionId: provider.id,
              modelVersionId: null,
              environment: 'local',
              status: 'failed',
              latencyMs: 12,
              errorCode: 'CLI_BRIDGE_VENDOR_MISMATCH',
              errorMessage: message,
              checkedByAdminUserId: 'admin-1',
              checkedAt: '2026-10-05T01:00:00Z',
            },
          },
          {
            ...provider,
            id: 'provider-2',
            code: 'codex-provider',
            displayName: 'Codex',
            protocol: 'cli-bridge',
            subscriptionVendor: 'codex',
          },
        ],
      }),
    )
    expect(html).toContain('/provider-icons/gemini-color.svg')
    expect(html).toContain('/provider-icons/openai.svg')
    expect(html).toContain(message)
    expect(html).not.toContain('CLI Bridge')
  })
})
