export type AudioMenuAction = 'fill' | 'replace' | 'export' | 'import' | 'records'
export type AudioMenuItem = {
  action: AudioMenuAction
  label: string
  reason?: '生成中' | '已齐全' | '无内容' | '准备上传…' | `上传中 ${number}%`
}

export function audioMenuItems(input: {
  permitted: boolean
  selected: number
  selectedHasContent: boolean
  selectedGenerating: boolean
  fillCount: number
  replaceCount: number
  filteredHasContent: boolean
  canImport: boolean
  upload: { uploading: boolean; progress: number | null }
}): AudioMenuItem[] {
  if (!input.permitted) return []
  const items: AudioMenuItem[] = []
  if (input.selected) {
    const unavailable = input.selectedGenerating
      ? '生成中'
      : input.selectedHasContent
        ? '已齐全'
        : '无内容'
    items.push(
      {
        action: 'fill',
        label: `补全音频（${input.fillCount}）`,
        reason: input.fillCount ? undefined : unavailable,
      },
      {
        action: 'replace',
        label: `替换音频（${input.replaceCount}）`,
        reason: input.replaceCount ? undefined : input.selectedGenerating ? '生成中' : '无内容',
      },
    )
  }
  const canExport = input.selected ? input.selectedHasContent : input.filteredHasContent
  items.push({
    action: 'export',
    label: '导出待配音文本…',
    reason: canExport ? undefined : '无内容',
  })
  if (input.canImport) {
    const { uploading, progress } = input.upload
    items.push({
      action: 'import',
      label: '导入配音包',
      ...(uploading && { reason: progress === null ? '准备上传…' : `上传中 ${progress}%` }),
    })
  }
  items.push({ action: 'records', label: '配音包记录' })
  return items
}
