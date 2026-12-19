import { Children, isValidElement, type ReactElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { CrudSheet } from '@/components/crud-sheet'
import { StoreMembershipSettings, StoreTierSettings } from '@/components/store-settings'
import {
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { LoadingButton } from '@/components/ui/loading-button'
import { Switch } from '@/components/ui/switch'
import type { StoreSettings } from '@/modules/purchases/store-settings'

const mocks = vi.hoisted(() => ({
  useState: vi.fn(),
  useActionState: vi.fn(),
  listed: vi.fn(),
  deactivate: vi.fn(),
}))
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: mocks.useState,
  useActionState: mocks.useActionState,
  useEffect: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/app/dashboard/(protected)/settings/parameters/system-actions', () => ({
  setStoreOfferListedAction: mocks.listed,
  deactivatePriceTierAction: mocks.deactivate,
  saveMembershipSettingsAction: vi.fn(),
  savePriceTierAction: vi.fn(),
}))

type Element = ReactElement<Record<string, unknown>>
const tierId = '71bc903a-154b-4909-8f83-d8815b127725'

function store(listed: boolean, revision: number): StoreSettings {
  const offer = {
    currentItem: {
      productId: `item_${revision}`,
      name: `道具${revision}`,
      priceFen: revision * 100,
    },
    scheduledSwitch: null,
    listed,
  }
  return {
    memberships: {
      quarterly: { ...offer, suggestedNextProductId: `quarter_next_${revision}` },
      yearly: { ...offer, suggestedNextProductId: `year_next_${revision}` },
    },
    tiers: [{ ...offer, id: tierId, active: true, suggestedNextProductId: `next_${revision}` }],
    suggestedNewTierProductId: `new_${revision}`,
    wordbooks: [],
    revision,
  }
}

function elements(node: ReactNode): Element[] {
  return Children.toArray(node).flatMap((child) => {
    if (!isValidElement<Record<string, unknown>>(child)) return []
    return [child, ...elements(child.props.children as ReactNode)]
  })
}

function find(node: ReactNode, predicate: (element: Element) => boolean): Element {
  const result = elements(node).find(predicate)
  if (!result) throw new Error('Expected UI element was not rendered')
  return result
}

function invoke(element: Element): ReactNode {
  if (typeof element.type !== 'function') throw new Error('Expected a function component')
  return (element.type as (props: Record<string, unknown>) => ReactNode)(element.props)
}

/** Shallow hook cells let the actual dialog event handlers run across prop refreshes, without a DOM. */
function confirmationHarness(kind: 'membership' | 'tier' | 'deactivate') {
  let cells: unknown[] = []
  let index = 0
  mocks.useState.mockImplementation((initial: unknown) => {
    const slot = index++
    if (!(slot in cells)) cells[slot] = initial
    return [
      cells[slot],
      (next: unknown) => {
        cells[slot] = typeof next === 'function' ? next(cells[slot]) : next
      },
    ]
  })
  return (snapshot: StoreSettings) => {
    // The surrounding table is a fresh render; only the mounted confirmation retains its hook cells.
    const dialogCells = cells
    cells = []
    index = 0
    const table =
      kind === 'membership'
        ? StoreMembershipSettings({ store: snapshot })
        : StoreTierSettings({ store: snapshot })
    const child = find(table, (element) =>
      kind === 'deactivate'
        ? typeof element.props.operation === 'function'
        : element.props.target === (kind === 'membership' ? 'quarterly' : tierId),
    )
    const confirmation = kind === 'deactivate' ? child : invoke(child)
    if (!isValidElement<Record<string, unknown>>(confirmation))
      throw new Error('Expected confirmation')
    cells = dialogCells
    index = 0
    return invoke(confirmation)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.useActionState.mockImplementation(
    (action: (state: ContentActionState, data: FormData) => Promise<ContentActionState>) => [
      {},
      (data: FormData) => action({}, data),
      false,
    ],
  )
  mocks.listed.mockResolvedValue({ success: 'saved' })
  mocks.deactivate.mockResolvedValue({ success: 'saved' })
})

describe('store confirmation snapshot across a server refresh', () => {
  it.each(['membership', 'tier'] as const)(
    'keeps %s labels, details, consequence and submitted operation together until closed',
    async (kind) => {
      const render = confirmationHarness(kind)
      let tree = render(store(true, 7))
      const changeOpen = find(tree, (element) => typeof element.props.onOpenChange === 'function')
        .props.onOpenChange as (open: boolean) => void
      changeOpen(true)
      tree = render(store(false, 8))

      expect(find(tree, (element) => element.type === AlertDialogTitle).props.children).toBe(
        '下架道具7？',
      )
      expect(
        find(tree, (element) => element.type === AlertDialogDescription).props.children,
      ).toContain('下架后停止接受新购买')
      const confirm = find(tree, (element) => element.type === LoadingButton)
      expect(confirm.props.children).toBe('下架')
      expect(confirm.props.variant).toBe('destructive')
      const trigger = find(tree, (element) => element.type === AlertDialogTrigger).props
        .render as Element
      expect(trigger.props.children).toBe('下架')
      expect(find(tree, (element) => element.props.item !== undefined).props.item).toEqual(
        store(true, 7).memberships.quarterly.currentItem,
      )
      const submit = find(tree, (element) => element.type === 'form').props.action as (
        data: FormData,
      ) => Promise<ContentActionState>
      await submit(new FormData())
      expect(mocks.listed).toHaveBeenLastCalledWith(
        kind === 'membership' ? 'quarterly' : tierId,
        false,
        7,
        {},
        expect.any(FormData),
      )

      changeOpen(false)
      tree = render(store(false, 8))
      expect(
        (find(tree, (element) => element.type === AlertDialogTrigger).props.render as Element).props
          .children,
      ).toBe('上架')
      const reopen = find(tree, (element) => typeof element.props.onOpenChange === 'function').props
        .onOpenChange as (open: boolean) => void
      reopen(true)
      tree = render(store(true, 9))
      expect(find(tree, (element) => element.type === AlertDialogTitle).props.children).toBe(
        '上架道具8？',
      )
      expect(find(tree, (element) => element.type === LoadingButton).props.variant).toBe('default')
      await (
        find(tree, (element) => element.type === 'form').props.action as (
          data: FormData,
        ) => Promise<ContentActionState>
      )(new FormData())
      expect(mocks.listed).toHaveBeenLastCalledWith(
        kind === 'membership' ? 'quarterly' : tierId,
        true,
        8,
        {},
        expect.any(FormData),
      )
    },
  )

  it('retains the deactivation name and revision when the tier is renamed during confirmation', async () => {
    const render = confirmationHarness('deactivate')
    let tree = render(store(false, 7))
    ;(
      find(tree, (element) => typeof element.props.onOpenChange === 'function').props
        .onOpenChange as (open: boolean) => void
    )(true)
    tree = render(store(false, 8))
    expect(find(tree, (element) => element.type === AlertDialogTitle).props.children).toBe(
      '停用道具7？',
    )
    expect(find(tree, (element) => element.type === LoadingButton).props.variant).toBe(
      'destructive',
    )
    await (
      find(tree, (element) => element.type === 'form').props.action as (
        data: FormData,
      ) => Promise<ContentActionState>
    )(new FormData())
    expect(mocks.deactivate).toHaveBeenCalledWith(tierId, 7, {}, expect.any(FormData))
  })
})

/** Retain each mounted component's hook cells; a fresh sheet key starts a fresh form. */
function editorHarness(kind: 'membership' | 'tier' | 'new-tier') {
  const state = new Map<string, unknown[]>()
  let cells: unknown[] = []
  let index = 0
  mocks.useState.mockImplementation((initial: unknown) => {
    const slot = index++
    const hookCells = cells
    if (!(slot in hookCells)) hookCells[slot] = initial
    return [
      hookCells[slot],
      (next: unknown) => {
        hookCells[slot] = typeof next === 'function' ? next(hookCells[slot]) : next
      },
    ]
  })
  function renderIn<T>(key: string, render: () => T): T {
    cells = state.get(key) ?? []
    state.set(key, cells)
    index = 0
    return render()
  }
  return (snapshot: StoreSettings) => {
    const table = renderIn('table', () =>
      kind === 'membership'
        ? StoreMembershipSettings({ store: snapshot })
        : StoreTierSettings({ store: snapshot }),
    )
    const sheetTree =
      kind === 'membership'
        ? table
        : renderIn('editor', () =>
            invoke(
              find(
                table,
                (element) =>
                  typeof element.type === 'function' &&
                  'store' in element.props &&
                  (kind === 'new-tier'
                    ? element.props.tier === undefined
                    : element.props.tier !== undefined),
              ),
            ),
          )
    const sheet = find(sheetTree, (element) => element.type === CrudSheet)
    const form = (sheet.props.children as (context: unknown) => Element)({
      state: {},
      formAction: vi.fn(),
      pending: false,
    })
    const tree = renderIn(`form-${form.key}`, () => invoke(form))
    return { sheet, tree }
  }
}

function itemFieldTree(tree: ReactNode): ReactNode[] {
  return elements(tree)
    .filter((element) => typeof element.props.prefix === 'string')
    .map(invoke)
}

function expectEditableId(tree: ReactNode, prefix: string, value: string) {
  const fields = elements(tree).filter((element) => element.props.name === `${prefix}ProductId`)
  expect(fields).toHaveLength(1)
  expect(fields[0]?.props).toMatchObject({ defaultValue: value })
  expect(fields[0]?.props.readOnly).not.toBe(true)
}

function toggleSchedule(tree: ReactNode) {
  const toggle = find(tree, (element) => element.type === Switch)
  ;(toggle.props.onCheckedChange as (checked: boolean) => void)(true)
}

describe('store item editors', () => {
  it.each([false, true])(
    'prefills editable membership IDs from the opening snapshot (existing schedule: %s)',
    (existing) => {
      const render = editorHarness('membership')
      const opening = store(false, 7)
      if (existing) {
        for (const kind of ['quarterly', 'yearly'] as const) {
          opening.memberships[kind].scheduledSwitch = {
            item: { productId: `${kind}_retained`, name: '正式会员', priceFen: 9900 },
            switchAt: '2030-04-01T00:00:00Z',
          }
        }
      }
      let result = render(opening)
      ;(result.sheet.props.onOpenChange as (open: boolean) => void)(true)
      result = render(opening)
      if (!existing) toggleSchedule(result.tree)
      result = render(store(false, 8))
      const fields = itemFieldTree(result.tree)
      expect(fields).toHaveLength(4)
      for (const kind of ['quarterly', 'yearly'] as const) {
        const current = fields.find((tree) =>
          elements(tree).some((element) => element.props.name === `${kind}ProductId`),
        )
        const next = fields.find((tree) =>
          elements(tree).some((element) => element.props.name === `${kind}NextProductId`),
        )
        expectEditableId(current, kind, opening.memberships[kind].currentItem.productId)
        expectEditableId(
          next,
          `${kind}Next`,
          existing ? `${kind}_retained` : opening.memberships[kind].suggestedNextProductId,
        )
      }
      // Reopening captures fresh server suggestions rather than reusing the old edit session.
      ;(result.sheet.props.onOpenChange as (open: boolean) => void)(true)
      result = render(store(false, 8))
      toggleSchedule(result.tree)
      result = render(store(false, 9))
      const next = itemFieldTree(result.tree).find((tree) =>
        elements(tree).some((element) => element.props.name === 'quarterlyNextProductId'),
      )
      expectEditableId(next, 'quarterlyNext', 'quarter_next_8')
    },
  )

  it.each([false, true])(
    'prefills editable tier IDs and keeps the opening item token (existing schedule: %s)',
    (existing) => {
      const render = editorHarness('tier')
      const opening = store(false, 7)
      const tier = opening.tiers[0]
      if (!tier) throw new Error('Missing tier fixture')
      if (existing)
        tier.scheduledSwitch = {
          item: { productId: 'tier_retained', name: '计划道具', priceFen: 3990 },
          switchAt: '2030-04-01T00:00:00Z',
        }
      let result = render(opening)
      ;(result.sheet.props.onOpenChange as (open: boolean) => void)(true)
      result = render(opening)
      if (!existing) toggleSchedule(result.tree)
      result = render(store(false, 8))
      expectEditableId(itemFieldTree(result.tree)[0], 'next', existing ? 'tier_retained' : 'next_7')
      expect(
        find(result.tree, (element) => element.props.name === 'currentProductId').props.value,
      ).toBe('item_7')
      expect(
        find(result.tree, (element) => element.props.name === 'productId').props,
      ).toMatchObject({ defaultValue: 'item_7' })
    },
  )

  it('defaults a new tier name without a price', () => {
    const render = editorHarness('new-tier')
    const { tree } = render(store(false, 7))
    const name = find(tree, (element) => element.props.name === 'name')
    expect(name.props).toMatchObject({ defaultValue: '单本词本永久解锁', maxLength: 20 })
  })
})

it('lists linked paid unarchived wordbooks under their tier and keeps the count visible', () => {
  const snapshot = store(false, 7)
  snapshot.wordbooks = (['paid', 'free', 'archived'] as const).map((availability) => ({
    wordbookId: availability,
    name: availability,
    tierId,
    availability,
    hasRelease: true,
    onSale: false,
  }))
  const tree = StoreTierSettings({ store: snapshot })
  const links = elements(tree).filter((element) => element.props.href)
  expect(links.map((link) => link.props.href)).toEqual(['/dashboard/wordbooks/paid'])
  expect(
    elements(tree).some((element) => {
      const children = Children.toArray(element.props.children as ReactNode)
      return children.includes(1) && children.includes(' 本')
    }),
  ).toBe(true)
})
