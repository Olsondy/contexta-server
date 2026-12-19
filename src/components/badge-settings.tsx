'use client'

import { ImagePlus, Plus, Search, Upload } from 'lucide-react'
import Image from 'next/image'
import {
  type ChangeEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import {
  deleteBadgeDefinitionAction,
  saveBadgeDefinitionAction,
  setBadgeEnabledAction,
} from '@/app/dashboard/(protected)/settings/parameters/actions'
import { AlertConfirmButton, ConfirmActionButton } from '@/components/action-buttons'
import { prepareBadgeImagePreview } from '@/components/badge-image-preview'
import { CrudSheet, type CrudSheetFormContext } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import type { AdminBadgeDefinition } from '@/modules/learning-rewards/admin-badge-service'
import {
  badgeActionLabels,
  badgeActions,
  badgeCondition,
  configurableBadgeActions,
} from '@/modules/learning-rewards/badge-definition'

type Action = (typeof badgeActions)[number]
const levels = [
  { value: 'silver', label: '银色' },
  { value: 'gold', label: '金色' },
]
const actionOptions = configurableBadgeActions.map((value) => ({
  value,
  label: badgeActionLabels[value],
}))
const cumulative: Partial<Record<Action, { label: string; hint: string }>> = {
  wordCompletion: { label: '累计学完单词数', hint: '按账户累计的不同单词计算。' },
  reviewCompleted: { label: '累计完成复习轮数', hint: '完成整轮复习才计数。' },
  practiceDay: {
    label: '累计练习天数',
    hint: '无须连续；一天内完成一轮练习或复习才计为一个练习日。',
  },
  wordbookCompletion: {
    label: '累计学完词本数',
    hint: '每本词本首次学完全部当前已发布单词后计数。',
  },
}
const assetPath = (id: string, version: string, state: 'color' | 'grayscale') =>
  `/badge-assets/${id}/${version}/${state}.png`

function Choice({
  id,
  value,
  options,
  onChange,
  label,
  name,
  invalid,
}: {
  id: string
  value: string
  options: { value: string; label: string }[]
  onChange: (value: string) => void
  label?: string
  name?: string
  invalid?: boolean
}) {
  return (
    <Select
      name={name}
      value={value}
      items={options}
      onValueChange={(value) => {
        if (typeof value === 'string') onChange(value)
      }}
    >
      <SelectTrigger
        id={id}
        className="w-full"
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function Section({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function BadgeForm({
  item,
  context: { state, formAction, pending },
  onClose,
}: {
  item?: AdminBadgeDefinition
  context: CrudSheetFormContext
  onClose: () => void
}) {
  const id = useId()
  const creating = !item
  const configurable = !item?.builtin
  const [name, setName] = useState(item?.name ?? '')
  const [description, setDescription] = useState(item?.description ?? '')
  const [material, setMaterial] = useState(item?.material ?? 'silver')
  const [action, setAction] = useState<Action>(item?.action ?? 'wordCompletion')
  const [threshold, setThreshold] = useState(String(item?.threshold ?? 1))
  const [resetText, setResetText] = useState(false)
  const [resetImage, setResetImage] = useState(false)
  const [upload, setUpload] = useState<{ file: File; color: string; grayscale: string }>()
  const [imageError, setImageError] = useState('')
  const [processing, setProcessing] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const generation = useRef(0)
  useEffect(
    () => () => {
      generation.current += 1
    },
    [],
  )
  const version = resetImage ? item?.defaultAssetVersion : item?.assetVersion
  const images =
    upload ??
    (item && version
      ? {
          color: assetPath(item.id, version, 'color'),
          grayscale: assetPath(item.id, version, 'grayscale'),
        }
      : undefined)
  const condition = badgeCondition({ action, threshold: Number(threshold) })
  const busy = pending || processing
  const dirty =
    creating ||
    name !== item.name ||
    description !== item.description ||
    material !== item.material ||
    action !== item.action ||
    threshold !== String(item.threshold) ||
    Boolean(upload) ||
    (resetImage && item.assetVersion !== item.defaultAssetVersion)
  const errors = state.fieldErrors ?? {}
  const cumulativeAction = cumulative[action]
  const restoreText =
    item?.builtin && item.defaultName !== undefined && item.defaultDescription !== undefined
  const imageMessages = imageError || errors.image?.join('；')

  async function chooseImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    if (!file) return
    const token = ++generation.current
    setProcessing(true)
    setImageError('')
    try {
      const previews = await prepareBadgeImagePreview(file)
      if (generation.current === token) {
        setUpload({ file, ...previews })
        setResetImage(false)
      }
    } catch (error) {
      if (generation.current === token)
        setImageError(error instanceof Error ? error.message : '图片处理失败，请重新选择。')
    } finally {
      if (generation.current === token) {
        setProcessing(false)
        if (fileInput.current) fileInput.current.value = ''
      }
    }
  }

  return (
    <SheetForm
      disabled={busy}
      action={(data) => {
        if (busy) return
        if (!images) {
          setImageError('请上传一张勋章图片。')
          document.getElementById(`${id}-upload`)?.focus()
          return
        }
        if (upload) data.set('image', upload.file)
        formAction(data)
      }}
      actions={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <LoadingButton
            type="submit"
            disabled={!dirty || processing}
            loading={pending}
            loadingLabel={creating ? '正在新增勋章…' : '正在保存勋章定义…'}
          >
            {creating ? '新增勋章' : '保存修改'}
          </LoadingButton>
        </>
      }
    >
      {item ? <input type="hidden" name="badgeId" value={item.id} /> : null}
      <input type="hidden" name="resetText" value={String(resetText)} />
      <input type="hidden" name="resetImage" value={String(resetImage)} />
      <div className="space-y-6">
        <Section
          title="基本信息"
          action={
            restoreText ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={name === item.defaultName && description === item.defaultDescription}
                onClick={() => {
                  setName(item.defaultName ?? '')
                  setDescription(item.defaultDescription ?? '')
                  setResetText(true)
                }}
              >
                恢复默认文案
              </Button>
            ) : undefined
          }
        >
          <Field data-invalid={Boolean(errors.name)}>
            <div className="flex items-center justify-between gap-3">
              <FieldLabel htmlFor={`${id}-name`}>勋章名称</FieldLabel>
              <span className="text-xs text-muted-foreground tabular-nums">{name.length}/20</span>
            </div>
            <Input
              id={`${id}-name`}
              name="name"
              required
              maxLength={20}
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setResetText(false)
              }}
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? `${id}-name-error` : undefined}
              placeholder="例如：一册功成"
            />
            <FieldError id={`${id}-name-error`}>{errors.name?.join('；')}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.description)}>
            <div className="flex items-center justify-between gap-3">
              <FieldLabel htmlFor={`${id}-description`}>展示说明</FieldLabel>
              <span className="text-xs text-muted-foreground tabular-nums">
                {description.length}/100
              </span>
            </div>
            <Textarea
              id={`${id}-description`}
              name="description"
              required
              maxLength={100}
              rows={2}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value)
                setResetText(false)
              }}
              aria-invalid={Boolean(errors.description)}
              aria-describedby={errors.description ? `${id}-description-error` : undefined}
              placeholder="向学习者说明这枚勋章的意义"
            />
            <FieldError id={`${id}-description-error`}>{errors.description?.join('；')}</FieldError>
          </Field>
          {configurable ? (
            <Field data-invalid={Boolean(errors.material)}>
              <FieldLabel htmlFor={`${id}-material`}>勋章等级</FieldLabel>
              <Choice
                id={`${id}-material`}
                name="material"
                value={material}
                options={levels}
                onChange={(value) => {
                  if (value === 'gold' || value === 'silver') setMaterial(value)
                }}
                invalid={Boolean(errors.material)}
              />
              <FieldError id={`${id}-material-error`}>{errors.material?.join('；')}</FieldError>
            </Field>
          ) : (
            <>
              <input type="hidden" name="material" value={material} />
              <div className="flex items-center gap-3 text-sm">
                <span className="text-muted-foreground">勋章等级</span>
                <Badge variant="outline">
                  <BadgeLabel>{material === 'gold' ? '金色' : '银色'}</BadgeLabel>
                </Badge>
              </div>
            </>
          )}
        </Section>
        <Separator />
        <Section
          title="勋章图片"
          action={
            item?.builtin && item.defaultAssetVersion ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!upload && version === item.defaultAssetVersion}
                onClick={() => {
                  setUpload(undefined)
                  setResetImage(true)
                  setImageError('')
                }}
              >
                使用默认素材
              </Button>
            ) : undefined
          }
        >
          <div className="flex flex-wrap gap-6">
            {(['color', 'grayscale'] as const).map((mode) => (
              <figure key={mode} className="space-y-2 text-center">
                {images ? (
                  <Image
                    unoptimized
                    src={images[mode]}
                    alt={`${name || '勋章'}${mode === 'color' ? '彩色' : '灰度'}预览`}
                    width={84}
                    height={84}
                    className="size-[84px] object-contain"
                  />
                ) : (
                  <div className="grid size-[84px] place-items-center rounded-lg border border-dashed bg-muted">
                    <ImagePlus className="size-7 text-muted-foreground" aria-hidden="true" />
                  </div>
                )}
                <figcaption className="text-xs text-muted-foreground">
                  {mode === 'color' ? '已获得 · 彩色' : '未获得 · 灰度'}
                </figcaption>
              </figure>
            ))}
          </div>
          <div className="flex items-center gap-3">
            <Button
              id={`${id}-upload`}
              type="button"
              variant="outline"
              onClick={() => fileInput.current?.click()}
              aria-invalid={Boolean(imageMessages)}
              aria-describedby={`${id}-image-hint ${id}-image-error`}
            >
              <Upload />
              {images ? '更换图片' : '上传图片'}
            </Button>
            <span
              className="min-w-0 truncate text-xs text-muted-foreground"
              title={upload?.file.name}
              role="status"
            >
              {processing
                ? '正在生成两份预览…'
                : (upload?.file.name ?? (images ? '当前素材' : '尚未选择图片'))}
            </span>
          </div>
          <Input
            ref={fileInput}
            type="file"
            accept="image/png"
            hidden
            className="hidden"
            onChange={chooseImage}
            aria-label="选择勋章 PNG 图片"
          />
          <p id={`${id}-image-hint`} className="text-xs text-muted-foreground leading-relaxed">
            正方形 PNG · 512–4096 px · 最大 5 MB
            <br />
            保留透明背景，灰度图自动生成。
          </p>
          <FieldError id={`${id}-image-error`}>{imageMessages}</FieldError>
        </Section>
        <Separator />
        <Section title="获得条件">
          {configurable ? (
            <>
              <Field data-invalid={Boolean(errors.action)}>
                <FieldLabel htmlFor={`${id}-action`}>触发动作</FieldLabel>
                <Choice
                  id={`${id}-action`}
                  name="action"
                  value={action}
                  options={actionOptions}
                  onChange={(value) => {
                    const next = badgeActions.find((candidate) => candidate === value)
                    if (next) {
                      setAction(next)
                      if (!cumulative[next]) setThreshold('1')
                    }
                  }}
                  invalid={Boolean(errors.action)}
                />
                <FieldError id={`${id}-action-error`}>{errors.action?.join('；')}</FieldError>
              </Field>
              {cumulativeAction ? (
                <Field data-invalid={Boolean(errors.threshold)}>
                  <FieldLabel htmlFor={`${id}-threshold`}>{cumulativeAction.label}</FieldLabel>
                  <Input
                    id={`${id}-threshold`}
                    name="threshold"
                    type="number"
                    min={1}
                    max={99999}
                    step={1}
                    required
                    value={threshold}
                    onChange={(event) => setThreshold(event.target.value)}
                    aria-invalid={Boolean(errors.threshold)}
                    aria-describedby={`${id}-threshold-hint ${id}-threshold-error`}
                  />
                  <p
                    id={`${id}-threshold-hint`}
                    className="text-xs text-muted-foreground leading-relaxed"
                  >
                    {cumulativeAction.hint}
                  </p>
                  <FieldError id={`${id}-threshold-error`}>
                    {errors.threshold?.join('；')}
                  </FieldError>
                </Field>
              ) : (
                <input type="hidden" name="threshold" value="1" />
              )}
            </>
          ) : (
            <>
              <input type="hidden" name="action" value={action} />
              <input type="hidden" name="threshold" value={threshold} />
            </>
          )}
          <p className="text-sm leading-relaxed">{condition}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>每个账户只获得一次</span>
            <span>
              {action === 'accountCreated'
                ? '静默获得'
                : action === 'buddyRedemption'
                  ? '兑换时提示新获得'
                  : action === 'yearlyMembershipActivated'
                    ? '购买或兑换时提示新获得'
                    : '学习时提示新获得'}
            </span>
          </div>
        </Section>
        {images ? (
          <>
            <Separator />
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground focus-visible:outline-ring">
                素材详情
              </summary>
              <dl className="mt-4 space-y-3 text-xs">
                {item ? (
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">勋章 ID</dt>
                    <dd className="break-all text-right font-mono">{item.id}</dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">素材版本</dt>
                  <dd className="font-mono">{upload ? '待保存' : version}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">图片规格</dt>
                  <dd>512 × 512 · PNG</dd>
                </div>
              </dl>
              <div className="mt-4 flex gap-4 text-xs">
                {(['color', 'grayscale'] as const).map((mode) => (
                  <a
                    key={mode}
                    href={images[mode]}
                    download={upload ? `badge-${mode}.png` : undefined}
                    target={upload ? undefined : '_blank'}
                    rel="noopener"
                    className="text-accent-strong underline underline-offset-4"
                  >
                    {upload ? '下载' : '查看'}
                    {mode === 'color' ? '彩色' : '灰度'}素材
                  </a>
                ))}
              </div>
            </details>
          </>
        ) : null}
        {state.error ? <FieldError role="alert">{state.error}</FieldError> : null}
      </div>
    </SheetForm>
  )
}

function BadgeEditor({ item }: { item?: AdminBadgeDefinition }) {
  const [open, setOpen] = useState(false)
  const [session, setSession] = useState(0)
  const changeOpen = useCallback((next: boolean) => {
    if (next) setSession((value) => value + 1)
    setOpen(next)
  }, [])
  return (
    <CrudSheet
      key={session}
      action={saveBadgeDefinitionAction}
      open={open}
      onOpenChange={changeOpen}
      trigger={
        item ? (
          <Button variant="outline" size="sm" aria-label={`编辑${item.name}`}>
            编辑
          </Button>
        ) : (
          <Button>
            <Plus />
            新增勋章
          </Button>
        )
      }
      title={item?.name ?? '新增勋章'}
      description={
        !item
          ? '设置展示信息、图片与获得条件'
          : item.builtin
            ? '修改勋章名称、说明与图片'
            : '修改勋章展示信息、图片与获得条件'
      }
    >
      {(context) => <BadgeForm item={item} context={context} onClose={() => setOpen(false)} />}
    </CrudSheet>
  )
}

export function BadgeSettings({ items }: { items: AdminBadgeDefinition[] }) {
  const id = useId()
  const [search, setSearch] = useState('')
  const [material, setMaterial] = useState('all')
  const [status, setStatus] = useState('all')
  const [grayscale, setGrayscale] = useState(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const filtered = items.filter(
    (item) =>
      (material === 'all' || item.material === material) &&
      (status === 'all' || item.enabled === (status === 'enabled')) &&
      `${item.name} ${item.description} ${badgeCondition(item)} ${item.id}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-3 p-4">
        <div className="min-w-48 flex-1 sm:max-w-72">
          <InputGroup>
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchInput}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索勋章名称或获得条件"
              aria-label="搜索勋章名称或获得条件"
            />
          </InputGroup>
        </div>
        <div className="w-28">
          <Choice
            id={`${id}-filter`}
            label="筛选勋章等级"
            value={material}
            options={[{ value: 'all', label: '全部等级' }, ...levels]}
            onChange={setMaterial}
          />
        </div>
        <div className="w-28">
          <Choice
            id={`${id}-status`}
            label="筛选勋章状态"
            value={status}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'enabled', label: '已启用' },
              { value: 'disabled', label: '已停用' },
            ]}
            onChange={setStatus}
          />
        </div>
        <Field orientation="horizontal" className="w-auto">
          <Checkbox id={`${id}-grayscale`} checked={grayscale} onCheckedChange={setGrayscale} />
          <FieldLabel htmlFor={`${id}-grayscale`}>灰度预览</FieldLabel>
        </Field>
        <div className="ml-auto">
          <BadgeEditor />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <caption className="sr-only">勋章目录与获得条件</caption>
            <TableHeader>
              <TableRow>
                <TableHead className="w-2/5">勋章</TableHead>
                <TableHead className="w-24 whitespace-nowrap">勋章等级</TableHead>
                <TableHead>获得条件</TableHead>
                <TableHead className="w-20 whitespace-nowrap">状态</TableHead>
                <TableHead className="w-48 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((item) => (
                <TableRow
                  key={[
                    item.id,
                    item.name,
                    item.description,
                    item.assetVersion,
                    item.material,
                    item.action,
                    item.threshold,
                    item.enabled,
                    item.canDelete,
                  ].join(':')}
                >
                  <TableCell>
                    <div className="flex min-w-44 items-center gap-3">
                      <Image
                        unoptimized
                        src={assetPath(
                          item.id,
                          item.assetVersion,
                          grayscale ? 'grayscale' : 'color',
                        )}
                        alt={`${item.name}${grayscale ? '灰度' : '彩色'}勋章`}
                        width={48}
                        height={48}
                        className="size-[48px] shrink-0 object-contain"
                      />
                      <div className="min-w-0">
                        <p className="font-medium wrap-anywhere">{item.name}</p>
                        <p
                          className="mt-0.5 max-w-[30ch] truncate text-xs text-muted-foreground"
                          title={item.description}
                        >
                          {item.description}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      <BadgeLabel>{item.material === 'gold' ? '金色' : '银色'}</BadgeLabel>
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <p className="min-w-40 max-w-[36ch] leading-relaxed">{badgeCondition(item)}</p>
                  </TableCell>
                  <TableCell>
                    <Badge variant="status">
                      <BadgeDot tone={item.enabled ? 'success' : 'neutral'} />
                      <BadgeLabel>{item.enabled ? '已启用' : '已停用'}</BadgeLabel>
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                      <BadgeEditor item={item} />
                      {item.enabled ? (
                        <AlertConfirmButton
                          action={setBadgeEnabledAction.bind(null, item.id, false)}
                          triggerLabel="停用"
                          title={`停用「${item.name}」？`}
                          description="停用后不再授予，未获得者不再看到这枚勋章。已经获得的勋章和获得日期保留，可随时恢复。"
                          confirmLabel="确认停用"
                          confirmVariant="default"
                        />
                      ) : (
                        <ConfirmActionButton
                          action={setBadgeEnabledAction.bind(null, item.id, true)}
                          label="恢复"
                        />
                      )}
                      {item.canDelete ? (
                        <AlertConfirmButton
                          action={deleteBadgeDefinitionAction.bind(null, item.id)}
                          triggerLabel="删除"
                          title={`删除「${item.name}」？`}
                          description="这枚新增勋章尚未被获得。删除后将从目录移除，无法恢复。"
                          confirmLabel="确认删除"
                          confirmVariant="destructive"
                        />
                      ) : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
              {!filtered.length ? (
                <TableRow>
                  <TableCell colSpan={5}>
                    <div className="flex flex-col items-center gap-2 py-12 text-center">
                      <Search className="mb-1 size-6 text-muted-foreground" aria-hidden="true" />
                      <p className="font-medium">没有匹配的勋章</p>
                      <p className="text-sm text-muted-foreground">
                        换个关键词，或清除筛选查看全部勋章。
                      </p>
                      <Button
                        variant="outline"
                        className="mt-3"
                        onClick={() => {
                          setSearch('')
                          setMaterial('all')
                          setStatus('all')
                          searchInput.current?.focus()
                        }}
                      >
                        清除筛选
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
        <p className="mt-3 text-xs text-muted-foreground" role="status">
          {filtered.length === items.length
            ? `共 ${items.length} 枚勋章`
            : `显示 ${filtered.length} / ${items.length} 枚勋章`}{' '}
          · {items.filter((item) => item.material === 'silver').length} 枚银色 ·{' '}
          {items.filter((item) => item.material === 'gold').length} 枚金色
        </p>
      </div>
    </div>
  )
}
