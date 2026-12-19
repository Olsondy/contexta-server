'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  type ProgressionActionState,
  saveProgressionAction,
} from '@/app/dashboard/(protected)/settings/rewards/progression-actions'
import {
  createProgressionDraft,
  type ProgressionSettings,
  progressionErrorTarget,
  progressionFormData,
  validateProgressionDraft,
} from '@/components/account-level-settings-state'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'

export function AccountLevelSettings({
  settings,
  active,
  onReveal,
}: {
  settings: ProgressionSettings
  active: boolean
  onReveal: () => void
}) {
  const router = useRouter()
  const [saved, setSaved] = useState(() => createProgressionDraft(settings))
  const [draft, setDraft] = useState(saved)
  const [state, setState] = useState<ProgressionActionState>({})
  const [pending, startTransition] = useTransition()
  const [focusTarget, setFocusTarget] = useState<string | null>(null)
  const latestSettings = useRef(settings)
  const changed = Object.keys(draft).filter((key) => draft[key] !== saved[key])
  // Refreshes from editing other parameters must not replace an unsaved level draft.
  useEffect(() => {
    if (latestSettings.current === settings) return
    latestSettings.current = settings
    if (changed.length || pending) return
    const next = createProgressionDraft(settings)
    setSaved(next)
    setDraft(next)
  }, [settings, changed.length, pending])

  useEffect(() => {
    if (!active || !focusTarget) return
    const field = document.getElementById(focusTarget)
    if (!field) return
    field.focus()
    field.scrollIntoView({ block: 'nearest' })
    setFocusTarget(null)
  }, [active, focusTarget])

  const revealError = (result: ProgressionActionState) => {
    setState(result)
    const target = progressionErrorTarget(result.fieldErrors, settings)
    onReveal()
    setFocusTarget(target.id)
  }

  return (
    <form
      noValidate
      className="flex h-full min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        if (pending) return
        const errors = validateProgressionDraft(draft, settings)
        if (Object.keys(errors).length) {
          revealError({ error: '请检查等级设置', fieldErrors: errors })
          return
        }
        const snapshot = { ...draft }
        startTransition(async () => {
          try {
            // Save all level thresholds together; advanced form levels are edited per buddy.
            const result = await saveProgressionAction({}, progressionFormData(snapshot))
            if (!result.success) {
              revealError(result)
              return
            }
            setSaved(snapshot)
            setState({})
            toast.success(result.success)
            router.refresh()
          } catch {
            revealError({ error: '等级设置暂时无法保存，请稍后重试。' })
          }
        })
      }}
    >
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-[16px]">
        <fieldset disabled={pending} className="min-w-0">
          <legend className="sr-only">累计 XP 门槛</legend>
          <Card className="@container">
            <CardHeader>
              <CardTitle>
                <h3>累计 XP</h3>
              </CardTitle>
              <CardDescription>从 Lv 1 起连续填写，末尾留空的等级不启用。</CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 items-start gap-x-8 gap-y-5 @md:grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-4 @6xl:grid-cols-5">
              {Array.from({ length: settings.maximumLevel }, (_, index) => {
                const level = index + 1
                const id = `level-${level}`
                const errors =
                  state.fieldErrors?.[`levels.${index}.minimumXp`] ??
                  state.fieldErrors?.[`levels.${index}.level`]
                return (
                  <div key={level} className="flex items-start gap-2">
                    <FieldLabel
                      htmlFor={id}
                      className="flex min-h-11 w-12 shrink-0 items-center tabular-nums md:min-h-8 pointer-coarse:min-h-11"
                    >
                      Lv {level}
                      <span className="sr-only"> 累计 XP</span>
                    </FieldLabel>
                    <div className="min-w-0 max-w-32 flex-1">
                      <Input
                        id={id}
                        type="number"
                        min={0}
                        max={2_147_483_647}
                        step={1}
                        value={draft[id] ?? ''}
                        readOnly={level === 1}
                        className="tabular-nums"
                        aria-invalid={Boolean(errors)}
                        aria-describedby={errors ? `${id}-error` : undefined}
                        onChange={(event) =>
                          setDraft((current) => ({ ...current, [id]: event.target.value }))
                        }
                      />
                      <FieldError id={`${id}-error`}>{errors?.join('；')}</FieldError>
                    </div>
                  </div>
                )
              })}
            </CardContent>
          </Card>
        </fieldset>
      </div>
      <footer className="shrink-0 space-y-3 border-t bg-card px-[16px] py-[12px]">
        {state.error ? (
          <div id="progression-errors" tabIndex={-1}>
            <FieldError>
              {[state.error, ...Object.values(state.fieldErrors ?? {}).flat()].join('；')}
            </FieldError>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm" aria-live="polite">
            {changed.length ? `${changed.length} 项未保存` : '无未保存修改'}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={pending || !changed.length}
              onClick={() => {
                setDraft(saved)
                setState({})
                setFocusTarget(null)
              }}
            >
              放弃修改
            </Button>
            <LoadingButton
              type="submit"
              loading={pending}
              disabled={!changed.length}
              loadingLabel="正在保存全部等级"
            >
              保存全部等级
            </LoadingButton>
          </div>
        </div>
      </footer>
    </form>
  )
}
