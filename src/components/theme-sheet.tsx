'use client'

import { X } from 'lucide-react'
import { type KeyboardEvent, useMemo, useState } from 'react'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { AlertConfirmButton } from '@/components/action-buttons'
import { CrudSheet, type CrudSheetAction } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import { findSimilarThemes } from '@/modules/content/theme-similarity'

export type ThemeSheetTheme = {
  id: string
  name: string
  archived: boolean
  scenes: string[]
  scopeRevisionId: string
  revisionNumber: number
}

type ThemeArchivedAction = (
  themeId: string,
  archived: boolean,
  state: ContentActionState,
  formData: FormData,
) => Promise<ContentActionState>

/**
 * Creates a theme, or renames one and appends scenes. Existing scenes cannot change (ADR 0091);
 * names are unique across themes (ADR 0113). While typing a name, similar themes are listed so a
 * near-synonym is noticed before a new theme is made; an archived one can be restored from there.
 */
export function ThemeSheet({
  theme,
  themes,
  action,
  setArchivedAction,
  canRestore,
  trigger,
}: {
  /** Absent when creating. */
  theme?: ThemeSheetTheme
  /** Every theme, archived included, for the similar-name list. */
  themes: readonly ThemeSheetTheme[]
  action: CrudSheetAction
  setArchivedAction: ThemeArchivedAction
  canRestore: boolean
  trigger: React.ReactElement
}) {
  const [name, setName] = useState(theme?.name ?? '')
  const [newScenes, setNewScenes] = useState<string[]>([])
  const [sceneDraft, setSceneDraft] = useState('')
  const similar = useMemo(
    () => findSimilarThemes(name, themes, theme?.id).slice(0, 5),
    [name, themes, theme?.id],
  )
  const existingScenes = theme?.scenes ?? []
  const changed =
    name.trim().length > 0 &&
    (theme ? name.trim() !== theme.name || newScenes.length > 0 : newScenes.length > 0)

  function addScene() {
    const scene = sceneDraft.trim()
    if (scene && ![...existingScenes, ...newScenes].includes(scene)) {
      setNewScenes((current) => [...current, scene])
    }
    setSceneDraft('')
  }
  function onSceneKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    addScene()
  }
  // Start from the theme as it is now each time the sheet opens, e.g. after a rename refreshed it.
  function reset(open: boolean) {
    if (!open) return
    setName(theme?.name ?? '')
    setNewScenes([])
    setSceneDraft('')
  }

  return (
    <CrudSheet
      action={action}
      trigger={trigger}
      title={theme ? '编辑主题' : '新建主题'}
      description={
        <span className="sr-only">{theme ? `编辑主题 ${theme.name}` : '新建内容主题'}</span>
      }
      onOpenChange={reset}
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          disabled={pending}
          actions={
            <LoadingButton type="submit" loading={pending} disabled={!changed}>
              {theme ? '保存' : '创建主题'}
            </LoadingButton>
          }
        >
          {state.error && !state.fieldErrors?.name && !state.fieldErrors?.scenes ? (
            <Alert variant="destructive">
              <AlertDescription>{state.error}</AlertDescription>
            </Alert>
          ) : null}
          {theme ? (
            <input type="hidden" name="expectedScopeRevisionId" value={theme.scopeRevisionId} />
          ) : null}
          {newScenes.map((scene) => (
            <input key={scene} type="hidden" name="scenes" value={scene} />
          ))}
          <Field data-invalid={state.fieldErrors?.name ? true : undefined}>
            <FieldLabel htmlFor="theme-name">主题名称</FieldLabel>
            <Input
              id="theme-name"
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              autoComplete="off"
              aria-invalid={state.fieldErrors?.name ? true : undefined}
            />
            <FieldError>{state.fieldErrors?.name?.[0]}</FieldError>
            {similar.length > 0 ? (
              <section aria-label="相似主题" className="overflow-hidden rounded-md border">
                <h3 className="bg-muted px-3 py-1.5 text-xs text-muted-foreground">相似主题</h3>
                <ul>
                  {similar.map((item) => (
                    <li
                      key={item.id}
                      className="flex items-center gap-3 border-t px-3 py-2 first:border-t-0"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="wrap-anywhere">{item.name}</span>
                          {item.archived ? <Badge variant="outline">已归档</Badge> : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {item.scenes.join('、')}
                        </p>
                      </div>
                      {item.archived && canRestore ? (
                        <AlertConfirmButton
                          action={setArchivedAction.bind(null, item.id, false)}
                          triggerLabel="恢复"
                          title={`恢复内容主题“${item.name}”？`}
                          description="恢复后可再用于新方案和新词本。"
                          confirmLabel="确认恢复"
                          confirmVariant="default"
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </Field>
          <Field data-invalid={state.fieldErrors?.scenes ? true : undefined}>
            <FieldLabel htmlFor="theme-scene">场景</FieldLabel>
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5 focus-within:ring-3 focus-within:ring-ring/50">
              {existingScenes.map((scene) => (
                <Badge key={scene} variant="secondary" className="max-w-full">
                  <span className="truncate">{scene}</span>
                </Badge>
              ))}
              {newScenes.map((scene) => (
                <Badge key={scene} variant="outline" className="max-w-full gap-1">
                  <span className="truncate">{scene}</span>
                  <button
                    type="button"
                    aria-label={`移除场景 ${scene}`}
                    className="-mr-1 rounded-sm text-muted-foreground hover:text-foreground"
                    onClick={() =>
                      setNewScenes((current) => current.filter((item) => item !== scene))
                    }
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </Badge>
              ))}
              <input
                id="theme-scene"
                value={sceneDraft}
                onChange={(event) => setSceneDraft(event.target.value)}
                onKeyDown={onSceneKeyDown}
                onBlur={addScene}
                maxLength={200}
                autoComplete="off"
                placeholder={theme ? '追加场景，按回车' : '输入场景后按回车'}
                className="min-w-40 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none"
              />
            </div>
            <FieldError>{state.fieldErrors?.scenes?.[0]}</FieldError>
            {theme && newScenes.length > 0 ? (
              <FieldDescription>
                保存后场景范围更新为 v{theme.revisionNumber + 1}，已生成的内容仍按原范围记录。
              </FieldDescription>
            ) : null}
          </Field>
        </SheetForm>
      )}
    </CrudSheet>
  )
}
