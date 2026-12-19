import type { adminProgressionService } from '@/modules/learning-rewards/admin-progression-service'

export type ProgressionSettings = Awaited<ReturnType<typeof adminProgressionService.list>>
export type ProgressionDraft = Record<string, string>

export function createProgressionDraft(settings: ProgressionSettings): ProgressionDraft {
  return Object.fromEntries([
    ...Array.from({ length: settings.maximumLevel }, (_, index) => [
      `level-${index + 1}`,
      String(
        settings.levels.find((entry) => entry.level === index + 1)?.minimumXp ??
          (index === 0 ? 0 : ''),
      ),
    ]),
  ])
}

export function progressionFormData(draft: ProgressionDraft): FormData {
  const data = new FormData()
  for (const [name, value] of Object.entries(draft)) data.set(name, value.trim())
  return data
}

export function validateProgressionDraft(
  draft: ProgressionDraft,
  settings: ProgressionSettings,
): Record<string, string[]> {
  const errors: Record<string, string[]> = {}
  let gap: number | undefined
  let previous = -1
  for (let index = 0; index < settings.maximumLevel; index++) {
    const raw = (draft[`level-${index + 1}`] ?? '').trim()
    const key = `levels.${index}.minimumXp`
    if (!raw) {
      gap ??= index
      if (index === 0) errors[key] = ['Lv 1 的累计 XP 必须为 0']
      continue
    }
    const value = Number(raw)
    if (gap !== undefined)
      errors[`levels.${gap}.minimumXp`] = ['请从 Lv 1 起连续填写，仅末尾等级可留空']
    if (!Number.isInteger(value) || value < 0 || value > 2_147_483_647) {
      errors[key] = ['请输入 0 至 2147483647 之间的整数']
    } else if (index === 0 && value !== 0) {
      errors[key] = ['Lv 1 的累计 XP 必须为 0']
    } else if (value <= previous) {
      errors[key] = ['累计 XP 必须高于上一级']
    }
    previous = value
  }
  return errors
}

export function progressionErrorTarget(
  errors: Record<string, string[]> | undefined,
  settings: ProgressionSettings,
) {
  for (let index = 0; index < settings.maximumLevel; index++) {
    if (errors?.[`levels.${index}.minimumXp`] || errors?.[`levels.${index}.level`]) {
      return { id: `level-${index + 1}` }
    }
  }
  return { id: 'progression-errors' }
}
