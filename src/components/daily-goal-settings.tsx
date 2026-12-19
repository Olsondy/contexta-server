'use client'
import { Plus } from 'lucide-react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useActionState, useCallback, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { goalConfigurationAction } from '@/app/dashboard/(protected)/settings/parameters/goal-actions'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import type { GoalConfiguration } from '@/modules/learning-rewards/admin-goal-service'
import { goalIntensities, goalSchedules } from '@/modules/learning-rewards/goal-plan-definition'
import { ActionGroup } from './action-group'
import { CrudSheet } from './crud-sheet'
import { SheetForm } from './sheet-layout'
import { Button } from './ui/button'
import { Field, FieldError, FieldLabel } from './ui/field'
import { Input } from './ui/input'
import { LoadingButton } from './ui/loading-button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

type Preset = GoalConfiguration['presets'][number]
const saveAction = goalConfigurationAction.bind(null, 'save')
const deleteAction = goalConfigurationAction.bind(null, 'delete')
const mappingAction = goalConfigurationAction.bind(null, 'mapping')
function Choice({
  value,
  onChange,
  items,
  label,
  name,
}: {
  value: string
  onChange: (v: string) => void
  items: { value: string; label: string }[]
  label: string
  name?: string
}) {
  return (
    <Select value={value} items={items} name={name} onValueChange={(v) => v && onChange(v)}>
      <SelectTrigger className="w-full" aria-label={label}>
        <SelectValue placeholder="请选择套组" />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
function PresetSheet({ preset, revision }: { preset?: Preset; revision: number }) {
  const prefix = useId()
  const [open, setOpen] = useState(false)
  const [draftRevision, setDraftRevision] = useState(revision)
  const [draft, setDraft] = useState({
    name: preset?.name ?? '',
    minutes: String(preset?.minutes ?? 15),
    questions: String(preset?.questions ?? 12),
    words: String(preset?.words ?? 3),
  })
  const changeOpen = useCallback(
    (value: boolean) => {
      if (value) {
        setDraft({
          name: preset?.name ?? '',
          minutes: String(preset?.minutes ?? 15),
          questions: String(preset?.questions ?? 12),
          words: String(preset?.words ?? 3),
        })
        setDraftRevision(revision)
      }
      setOpen(value)
    },
    [preset, revision],
  )
  return (
    <CrudSheet
      action={saveAction}
      open={open}
      onOpenChange={changeOpen}
      title={preset ? '编辑套组' : '新增套组'}
      description="设置每日累计的练习时间、有效题数和完成词数。"
      trigger={
        preset ? (
          <Button variant="outline" size="sm" aria-label={`编辑${preset.name}`}>
            编辑
          </Button>
        ) : (
          <Button>
            <Plus aria-hidden="true" data-icon="inline-start" />
            新增套组
          </Button>
        )
      }
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          disabled={pending}
          actions={
            <LoadingButton type="submit" loading={pending} loadingLabel="正在保存套组…">
              保存套组
            </LoadingButton>
          }
        >
          <input type="hidden" name="revision" value={draftRevision} />
          {preset && <input type="hidden" name="id" value={preset.id} />}
          <Field>
            <FieldLabel htmlFor={`${prefix}-name`}>套组名称</FieldLabel>
            <Input
              id={`${prefix}-name`}
              name="name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              required
              maxLength={40}
            />
            <FieldError>{state.fieldErrors?.name?.join('；')}</FieldError>
          </Field>
          {(['minutes', 'questions', 'words'] as const).map((key, i) => (
            <Field key={key}>
              <FieldLabel htmlFor={`${prefix}-${key}`}>
                {['练习时间（分钟）', '有效题数（题）', '完成词数（词）'][i]}
              </FieldLabel>
              <Input
                id={`${prefix}-${key}`}
                name={key}
                type="number"
                min={1}
                max={[1440, 100, 1000][i]}
                step={1}
                required
                value={draft[key]}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
              <FieldError>{state.fieldErrors?.[key]?.join('；')}</FieldError>
            </Field>
          ))}
          <p className="text-sm text-muted-foreground">
            修改用于后续目标设置，已有学习者的目标保持原值。
          </p>
          {state.error && (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          )}
        </SheetForm>
      )}
    </CrudSheet>
  )
}
function DeleteSheet({ preset, config }: { preset: Preset; config: GoalConfiguration }) {
  const [replacement, setReplacement] = useState('')
  const referenced = config.mapping.includes(preset.id),
    items = config.presets
      .filter((p) => p.id !== preset.id)
      .map((p) => ({ value: p.id, label: p.name }))
  return (
    <CrudSheet
      action={deleteAction}
      title={`删除“${preset.name}”`}
      description={
        referenced
          ? '选择替代套组后删除，已有学习者的目标不受影响。'
          : '删除后，已有学习者的目标不受影响。'
      }
      trigger={
        <Button variant="destructive" size="sm" aria-label={`删除${preset.name}`}>
          删除
        </Button>
      }
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          disabled={pending}
          actions={
            <LoadingButton
              variant="destructive"
              type="submit"
              loading={pending}
              loadingLabel="正在删除套组…"
              disabled={referenced && !replacement}
            >
              删除套组
            </LoadingButton>
          }
        >
          <input type="hidden" name="revision" value={config.revision} />
          <input type="hidden" name="id" value={preset.id} />
          {referenced && (
            <Field>
              <FieldLabel>替代套组</FieldLabel>
              {items.length ? (
                <Choice
                  value={replacement}
                  onChange={setReplacement}
                  items={items}
                  label="替代套组"
                  name="replacementId"
                />
              ) : (
                <p className="text-sm text-muted-foreground">请先新增一个可替代的套组。</p>
              )}
              <FieldError>{state.fieldErrors?.replacementId?.join('；')}</FieldError>
            </Field>
          )}
          {state.error && (
            <p role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          )}
        </SheetForm>
      )}
    </CrudSheet>
  )
}
export function DailyGoalSettings({ config }: { config: GoalConfiguration }) {
  const params = useSearchParams(),
    router = useRouter()
  const tab = params.get('goalTab') === 'mapping' ? 'mapping' : 'presets'
  const [mapping, setMapping] = useState(config.mapping),
    [sourceRevision, setSourceRevision] = useState(config.revision)
  const [state, formAction, pending] = useActionState(mappingAction, {} as ContentActionState)
  const [schedule, setSchedule] = useState('0'),
    [intensity, setIntensity] = useState('0')
  const [baseMapping, setBaseMapping] = useState(config.mapping)
  const submitted = useRef(mapping)
  const dirty = JSON.stringify(mapping) !== JSON.stringify(baseMapping)
  useEffect(() => {
    if (state.success) {
      toast.success(state.success)
      setBaseMapping(submitted.current)
      router.refresh()
    }
  }, [state, router])
  useEffect(() => {
    if (config.revision > sourceRevision && !dirty) {
      setMapping(config.mapping)
      setBaseMapping(config.mapping)
      setSourceRevision(config.revision)
    }
  }, [config.mapping, config.revision, sourceRevision, dirty])
  const items = config.presets.map((p) => ({ value: p.id, label: p.name })),
    preview = config.presets.find((p) => p.id === mapping[Number(schedule) * 4 + Number(intensity)])
  function switchTab(value: string) {
    const query = new URLSearchParams(params)
    query.set('goalTab', value)
    window.history.replaceState(null, '', `/dashboard/settings/parameters?${query}`)
  }
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => switchTab(String(v))}
      className="min-h-0 min-w-0 flex-1 gap-0 overflow-hidden"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-[16px] py-[12px]">
        <TabsList variant="line" motion="slide" aria-label="每日目标分类" className="gap-4 px-0">
          <TabsTrigger value="presets">目标套组</TabsTrigger>
          <TabsTrigger value="mapping">答案映射</TabsTrigger>
        </TabsList>
        <ActionGroup primary={<PresetSheet revision={config.revision} />} />
      </div>
      <TabsContent
        value="presets"
        motion="slide"
        className="min-h-0 min-w-0 overflow-y-auto p-[16px]"
      >
        <div className="overflow-hidden rounded-lg border">
          <Table aria-label="每日目标套组">
            <TableHeader>
              <TableRow>
                <TableHead className="w-1/3">套组名称</TableHead>
                <TableHead>练习时间</TableHead>
                <TableHead>有效题数</TableHead>
                <TableHead>完成词数</TableHead>
                <TableHead>答案组合</TableHead>
                <TableHead className="w-36 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {config.presets.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="whitespace-normal">
                    <span className="font-medium wrap-anywhere">{p.name}</span>
                  </TableCell>
                  <TableCell className="tabular-nums">{p.minutes} 分钟</TableCell>
                  <TableCell className="tabular-nums">{p.questions} 题</TableCell>
                  <TableCell className="tabular-nums">{p.words} 词</TableCell>
                  <TableCell className="tabular-nums">
                    {config.mapping.filter((id) => id === p.id).length} 种
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                      <PresetSheet preset={p} revision={config.revision} />
                      <DeleteSheet preset={p} config={config} />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </TabsContent>
      <TabsContent
        value="mapping"
        motion="slide"
        className="min-h-0 min-w-0 overflow-y-auto p-[16px]"
      >
        <form
          action={formAction}
          onSubmit={() => {
            submitted.current = [...mapping]
          }}
        >
          <fieldset disabled={pending}>
            <input type="hidden" name="revision" value={sourceRevision} />
            <input type="hidden" name="mapping" value={JSON.stringify(mapping)} />
            <div className="overflow-hidden rounded-lg border">
              <Table aria-label="时间安排与练习量的答案映射">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col" className="min-w-44">
                      时间安排／练习量
                    </TableHead>
                    {goalIntensities.map((s, i) => (
                      <TableHead key={s} scope="col" className="min-w-40 whitespace-normal">
                        {'ABCD'[i]} · {s}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {goalSchedules.map((s, row) => (
                    <TableRow key={s}>
                      <TableHead scope="row" className="whitespace-normal">
                        {'ABCD'[row]} · {s}
                      </TableHead>
                      {goalIntensities.map((v, col) => (
                        <TableCell key={v}>
                          <Choice
                            value={mapping[row * 4 + col] ?? ''}
                            items={items}
                            label={`${s}，${v}`}
                            onChange={(id) =>
                              setMapping((m) => m.map((p, i) => (i === row * 4 + col ? id : p)))
                            }
                          />
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!dirty || pending}
                onClick={() => {
                  setMapping(config.mapping)
                  setBaseMapping(config.mapping)
                  setSourceRevision(config.revision)
                }}
              >
                撤销调整
              </Button>
              <LoadingButton
                type="submit"
                loading={pending}
                loadingLabel="正在保存映射…"
                disabled={!dirty}
              >
                保存映射
              </LoadingButton>
            </div>
            {state.error && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {state.error}
              </p>
            )}
          </fieldset>
        </form>
        <section className="mt-6 space-y-4 border-t pt-5">
          <h3 className="text-base font-medium">试选答案</h3>
          <div className="grid gap-4 md:grid-cols-2">
            <Field>
              <FieldLabel>你通常怎么安排英语练习？</FieldLabel>
              <Choice
                value={schedule}
                onChange={setSchedule}
                items={goalSchedules.map((s, i) => ({ value: String(i), label: s }))}
                label="试选时间安排"
              />
            </Field>
            <Field>
              <FieldLabel>你希望每天的练习量是？</FieldLabel>
              <Choice
                value={intensity}
                onChange={setIntensity}
                items={goalIntensities.map((s, i) => ({ value: String(i), label: s }))}
                label="试选练习量"
              />
            </Field>
          </div>
          <p className="text-sm" aria-live="polite">
            {preview
              ? `${preview.name} · ${preview.minutes} 分钟 / ${preview.questions} 题 / ${preview.words} 词`
              : '所选套组已不存在，请重新配置映射。'}
            {dirty ? '（按当前编辑预览）' : ''}
          </p>
        </section>
      </TabsContent>
    </Tabs>
  )
}
