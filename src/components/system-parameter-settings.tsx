'use client'

import { useState } from 'react'
import {
  resetAccentVoicesAction,
  resetStorageRoutingAction,
  resetSystemParameterAction,
  resetTrialWordCountAction,
  saveAccentVoicesAction,
  saveStorageRoutingAction,
  saveSystemParameterAction,
} from '@/app/dashboard/(protected)/settings/parameters/system-actions'
import { AlertConfirmButton } from '@/components/action-buttons'
import { CrudSheet, type CrudSheetFormContext } from '@/components/crud-sheet'
import { SheetForm } from '@/components/sheet-layout'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  resourceStoragePurposes,
  type StorageBackend,
  type StorageRoutingOverrides,
} from '@/modules/object-storage/routing-policy'
import {
  type AccentVoiceSettings,
  accentVoicesParameter,
  audioAccents,
  avatarUploadLimitParameter as definition,
  storageRoutingParameter,
  trialWordCountParameter,
} from '@/modules/system-parameters/registry'

type StorageRouting = {
  defaultBackend: StorageBackend | 'fake'
  overrides: StorageRoutingOverrides
  revision: number | null
}

export function SystemParameterSettings({
  parameter,
  accentVoiceSettings,
  trialWordCount = { value: trialWordCountParameter.defaultValue, revision: null },
  storageRouting = { defaultBackend: 'local', overrides: {}, revision: null },
}: {
  parameter: { value: number; revision: number | null }
  accentVoiceSettings?: AccentVoiceSettings
  trialWordCount?: { value: number; revision: number | null }
  storageRouting?: StorageRouting
}) {
  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>参数</TableHead>
              <TableHead>当前值</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell className="font-medium">{definition.label}</TableCell>
              <TableCell>{parameter.value} 次 / 24 小时</TableCell>
              <TableCell>{parameter.revision === null ? '默认值' : '已配置'}</TableCell>
              <TableCell className="text-right">
                <div className="flex items-center justify-end gap-2">
                  <CrudSheet
                    action={saveSystemParameterAction}
                    title={parameter.revision === null ? '新增配置' : '编辑参数'}
                    description="设置每个账户在任意 24 小时内可成功上传头像的次数。"
                    trigger={
                      <Button variant="outline" size="sm">
                        {parameter.revision === null ? '新增配置' : '编辑'}
                      </Button>
                    }
                  >
                    {({ state, formAction, pending }) => (
                      <SheetForm
                        action={formAction}
                        disabled={pending}
                        actions={
                          <LoadingButton type="submit" loading={pending} loadingLabel="正在保存…">
                            保存
                          </LoadingButton>
                        }
                      >
                        <input type="hidden" name="revision" value={parameter.revision ?? ''} />
                        <Field>
                          <FieldLabel htmlFor="avatar-upload-limit">上传次数上限</FieldLabel>
                          <Input
                            id="avatar-upload-limit"
                            name="value"
                            type="number"
                            min={definition.minimum}
                            max={definition.maximum}
                            step={1}
                            defaultValue={parameter.value}
                            required
                          />
                        </Field>
                        {state.error ? (
                          <p role="alert" className="text-sm text-destructive">
                            {state.error}
                          </p>
                        ) : null}
                      </SheetForm>
                    )}
                  </CrudSheet>
                  {parameter.revision !== null ? (
                    <AlertConfirmButton
                      action={resetSystemParameterAction.bind(null, parameter.revision)}
                      triggerLabel="恢复默认"
                      title="恢复默认上限？"
                      description="删除自定义配置，上限恢复为每 24 小时 10 次。"
                      confirmLabel="恢复默认"
                      confirmVariant="default"
                    />
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell className="font-medium">{trialWordCountParameter.label}</TableCell>
              <TableCell>前 {trialWordCount.value} 个词</TableCell>
              <TableCell>{trialWordCount.revision === null ? '默认值' : '已配置'}</TableCell>
              <TableCell className="text-right">
                <div className="flex items-center justify-end gap-2">
                  <CrudSheet
                    action={saveSystemParameterAction}
                    title={trialWordCount.revision === null ? '新增配置' : '编辑参数'}
                    description="未取得词本权益时，付费词本按词本顺序开放的词数。"
                    trigger={
                      <Button variant="outline" size="sm">
                        {trialWordCount.revision === null ? '新增配置' : '编辑'}
                      </Button>
                    }
                  >
                    {({ state, formAction, pending }) => (
                      <SheetForm
                        action={formAction}
                        disabled={pending}
                        actions={
                          <LoadingButton type="submit" loading={pending} loadingLabel="正在保存…">
                            保存
                          </LoadingButton>
                        }
                      >
                        <input type="hidden" name="parameter" value="trialWordCount" />
                        <input
                          type="hidden"
                          name="revision"
                          value={trialWordCount.revision ?? ''}
                        />
                        <Field>
                          <FieldLabel htmlFor="trial-word-count">试学词数</FieldLabel>
                          <Input
                            id="trial-word-count"
                            name="value"
                            type="number"
                            min={trialWordCountParameter.minimum}
                            max={trialWordCountParameter.maximum}
                            step={trialWordCountParameter.step}
                            defaultValue={trialWordCount.value}
                            required
                          />
                        </Field>
                        {state.error ? (
                          <p role="alert" className="text-sm text-destructive">
                            {state.error}
                          </p>
                        ) : null}
                      </SheetForm>
                    )}
                  </CrudSheet>
                  {trialWordCount.revision !== null ? (
                    <AlertConfirmButton
                      action={resetTrialWordCountAction.bind(null, trialWordCount.revision)}
                      triggerLabel="恢复默认"
                      title="恢复默认试学词数？"
                      description={`删除自定义配置，试学词数恢复为 ${trialWordCountParameter.defaultValue} 个。`}
                      confirmLabel="恢复默认"
                      confirmVariant="default"
                    />
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell className="font-medium">{storageRoutingParameter.label}</TableCell>
              <TableCell>
                <div className="space-y-1">
                  <p>
                    默认：
                    {storageRouting.defaultBackend === 'local'
                      ? '本机存储'
                      : storageRouting.defaultBackend === 's3'
                        ? 'S3'
                        : '测试存储'}
                  </p>
                  {resourceStoragePurposes.map(({ key, label }) =>
                    storageRouting.overrides[key] ? (
                      <p key={key}>
                        {label}：{storageRouting.overrides[key] === 's3' ? 'S3' : '本机存储'}
                      </p>
                    ) : null,
                  )}
                </div>
              </TableCell>
              <TableCell>{storageRouting.revision === null ? '默认值' : '已配置'}</TableCell>
              <TableCell className="text-right">
                <div className="flex items-center justify-end gap-2">
                  <StorageRoutingEditor routing={storageRouting} />
                  {storageRouting.revision !== null ? (
                    <AlertConfirmButton
                      action={resetStorageRoutingAction.bind(null, storageRouting.revision)}
                      triggerLabel="恢复默认"
                      title="恢复资源存储默认值？"
                      description="删除页面配置后，默认后端重新读取环境默认值，所有用途例外也会清除。已有文件保持原位置。"
                      confirmLabel="恢复默认"
                      confirmVariant="default"
                    />
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
            {accentVoiceSettings ? <AccentVoiceSettingsRow settings={accentVoiceSettings} /> : null}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

function AccentVoiceSettingsRow({ settings }: { settings: AccentVoiceSettings }) {
  return (
    <TableRow id="audio-accent-voices">
      <TableCell className="font-medium">{accentVoicesParameter.label}</TableCell>
      <TableCell>
        <div className="space-y-1">
          {audioAccents.map(({ key, label }) => {
            const accent = settings.accents[key]
            return (
              <p key={key} className={accent.status === 'unavailable' ? 'text-warning' : undefined}>
                {label}：
                {accent.status === 'usable'
                  ? accent.displayName
                  : accent.status === 'unset'
                    ? '不生成'
                    : '原音色已不可用'}
              </p>
            )
          })}
        </div>
      </TableCell>
      <TableCell>{settings.revision === null ? '默认值' : '已配置'}</TableCell>
      <TableCell className="text-right">
        <div className="flex items-center justify-end gap-2">
          <CrudSheet
            action={saveAccentVoicesAction}
            title="编辑口音音色"
            description={settings.providerName ?? '请先在模型服务中启用语音服务。'}
            trigger={
              <Button variant="outline" size="sm" aria-label="编辑口音音色">
                编辑
              </Button>
            }
          >
            {(context) => (
              <AccentVoiceForm key={settings.revision} settings={settings} {...context} />
            )}
          </CrudSheet>
          {settings.revision !== null ? (
            <AlertConfirmButton
              action={resetAccentVoicesAction.bind(null, settings.revision)}
              triggerLabel="恢复默认"
              title="恢复口音音色默认值？"
              description="美音与英音均设为不生成。"
              confirmLabel="恢复默认"
              confirmVariant="default"
            />
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  )
}

function AccentVoiceForm({
  settings,
  state,
  formAction,
  pending,
}: {
  settings: AccentVoiceSettings
} & CrudSheetFormContext) {
  const [selected, setSelected] = useState(() => {
    function initial(accent: AccentVoiceSettings['accents']['american']) {
      if (accent.status === 'usable') return `voice:${accent.voiceCode}`
      return accent.status === 'unset' ? 'none' : 'unavailable'
    }
    return {
      american: initial(settings.accents.american),
      british: initial(settings.accents.british),
    }
  })
  const choices = [
    { value: 'none', label: '不生成' },
    ...settings.voices.map(({ voiceCode, displayName }) => ({
      value: `voice:${voiceCode}`,
      label: displayName,
    })),
  ]
  return (
    <SheetForm
      action={formAction}
      disabled={pending}
      actions={
        <LoadingButton
          type="submit"
          loading={pending}
          loadingLabel="正在保存…"
          disabled={!settings.providerCode || Object.values(selected).includes('unavailable')}
        >
          保存
        </LoadingButton>
      }
    >
      <input type="hidden" name="revision" value={settings.revision ?? ''} />
      <input type="hidden" name="providerCode" value={settings.providerCode ?? ''} />
      {settings.providerCode
        ? audioAccents.map(({ key, label }) => {
            const unavailable = selected[key] === 'unavailable'
            const items = unavailable
              ? [{ value: 'unavailable', label: '原音色已不可用，请重新选择' }, ...choices]
              : choices
            return (
              <Field key={key}>
                <FieldLabel htmlFor={`accent-voice-${key}`}>{label}</FieldLabel>
                <Select
                  name={key}
                  value={selected[key]}
                  items={items}
                  onValueChange={(value) => {
                    if (value) setSelected((current) => ({ ...current, [key]: value }))
                  }}
                >
                  <SelectTrigger id={`accent-voice-${key}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {items.map(({ value, label: name }) => (
                      <SelectItem key={value} value={value} disabled={value === 'unavailable'}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )
          })
        : null}
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </SheetForm>
  )
}

function StorageRoutingEditor({ routing }: { routing: StorageRouting }) {
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState(routing.revision)
  const [defaultBackend, setDefaultBackend] = useState<StorageBackend | 'fake'>(
    routing.defaultBackend,
  )
  const [overrides, setOverrides] = useState(routing.overrides)
  const configured = resourceStoragePurposes.filter(({ key }) => overrides[key] !== undefined)
  const available = resourceStoragePurposes.filter(({ key }) => overrides[key] === undefined)
  return (
    <CrudSheet
      action={saveStorageRoutingAction}
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          setRevision(routing.revision)
          setDefaultBackend(routing.defaultBackend)
          setOverrides(routing.overrides)
        }
        setOpen(nextOpen)
      }}
      title="编辑资源存储映射"
      description="先选择所有用途的默认存储；只有需要单独指定的用途再添加例外。"
      trigger={
        <Button variant="outline" size="sm">
          编辑
        </Button>
      }
    >
      {({ state, formAction, pending }) => (
        <SheetForm
          action={formAction}
          disabled={pending}
          actions={
            <LoadingButton type="submit" loading={pending} loadingLabel="正在保存…">
              保存
            </LoadingButton>
          }
        >
          <input type="hidden" name="revision" value={revision ?? ''} />
          <Field>
            <FieldLabel htmlFor="storage-default-backend">默认存储后端</FieldLabel>
            <Select
              name="defaultBackend"
              value={defaultBackend === 'fake' ? 's3' : defaultBackend}
              onValueChange={(value) => {
                if (value === 'local' || value === 's3') setDefaultBackend(value)
              }}
              items={[
                { value: 's3', label: 'S3' },
                { value: 'local', label: '本机存储' },
              ]}
            >
              <SelectTrigger id="storage-default-backend">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="s3">S3</SelectItem>
                <SelectItem value="local">本机存储</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {configured.map(({ key, label }) => (
            <div key={key} className="flex items-center justify-between gap-3">
              <div>
                <FieldLabel htmlFor={`storage-backend-${key}`}>{label}</FieldLabel>
                <Select
                  name={key}
                  value={overrides[key]}
                  onValueChange={(value) => {
                    if (value === 'local' || value === 's3')
                      setOverrides((current) => ({ ...current, [key]: value }))
                  }}
                  items={[
                    { value: 's3', label: 'S3' },
                    { value: 'local', label: '本机存储' },
                  ]}
                >
                  <SelectTrigger id={`storage-backend-${key}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="s3">S3</SelectItem>
                    <SelectItem value="local">本机存储</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`移除${label}的存储例外`}
                onClick={() =>
                  setOverrides((current) => {
                    const next = { ...current }
                    delete next[key]
                    return next
                  })
                }
              >
                移除
              </Button>
            </div>
          ))}
          {available.length ? (
            <Field>
              <FieldLabel htmlFor="storage-routing-purpose">添加存储例外</FieldLabel>
              <Select
                value={null}
                onValueChange={(value) => {
                  const purpose = available.find(({ key }) => key === value)
                  if (purpose)
                    setOverrides((current) => ({
                      ...current,
                      [purpose.key]: defaultBackend === 'local' ? 's3' : 'local',
                    }))
                }}
                items={available.map(({ key, label }) => ({ value: key, label }))}
              >
                <SelectTrigger
                  id="storage-routing-purpose"
                  className="w-full"
                  aria-describedby={state.error ? 'storage-routing-error' : undefined}
                >
                  <SelectValue placeholder="选择资源用途" />
                </SelectTrigger>
                <SelectContent>
                  {available.map(({ key, label }) => (
                    <SelectItem key={key} value={key}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
          {!configured.length ? (
            <p className="text-sm text-muted-foreground">
              未配置例外，所有用途使用上方选择的默认存储。
            </p>
          ) : null}
          {state.error ? (
            <p id="storage-routing-error" role="alert" className="text-sm text-destructive">
              {state.error}
            </p>
          ) : null}
        </SheetForm>
      )}
    </CrudSheet>
  )
}
