import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { WordbookForm } from '@/components/wordbook-form'

const defaults = {
  name: '词本',
  titleEn: 'Words',
  coverPresetKey: 'arch-book' as const,
  purposeName: '雅思',
  description: '',
}
const pricing = {
  tierId: 'tier-one',
  revision: 7,
  tiers: [{ id: 'tier-one', name: '单本永久解锁', priceFen: 2990 }],
}

function render(accessTier: 'paid' | 'free', canWriteStore: boolean) {
  return renderToStaticMarkup(
    <WordbookForm
      mode="edit"
      state={{}}
      pending={false}
      formAction={vi.fn()}
      defaultValues={{ ...defaults, accessTier }}
      pricing={canWriteStore ? pricing : undefined}
    />,
  )
}

describe('wordbook pricing form permissions', () => {
  it('shows a labelled tier select and the fixed revision for paid store writers', () => {
    const html = render('paid', true)
    expect(html).toContain('id="wordbook-price-tier"')
    expect(html).toContain('单本永久解锁 · ¥29.9')
    expect(html).not.toContain('¥29.90')
    expect(html).toContain('name="storeRevision" value="7"')
  })
  it.each([
    ['free', true],
    ['paid', false],
    ['free', false],
  ] as const)(
    'omits tier controls and revision for %s access with store write=%s',
    (access, canWrite) => {
      const html = render(access, canWrite)
      expect(html).not.toContain('id="wordbook-price-tier"')
      expect(html).not.toContain('name="storeRevision"')
      expect(html).not.toContain('name="tierId"')
    },
  )
})
