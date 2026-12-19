/** Select items for the three phase-one entitlement kinds (ADR 0104 §3–4). */
export function entitlementTermsItems(
  wordbooks: Array<{ id: string; name: string; accessTier: 'free' | 'paid' }>,
) {
  return [
    { value: 'quarterly', label: '季度会员（90 天）' },
    { value: 'yearly', label: '年度会员（365 天）' },
    ...wordbooks.map((wordbook) => ({
      value: wordbook.id,
      label:
        wordbook.accessTier === 'paid'
          ? `${wordbook.name}（永久）`
          : `${wordbook.name}（永久，当前免费）`,
    })),
  ]
}
