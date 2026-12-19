'use client'

import { Music, Pause, Play, Server, Upload } from 'lucide-react'
import Image from 'next/image'
import { useEffect, useId, useRef, useState } from 'react'
import type { CrudSheetFormContext } from '@/components/crud-sheet'
import { ProviderVendorCards } from '@/components/provider-vendor-cards'
import { SheetForm } from '@/components/sheet-layout'
import { SpeechReferencePreview } from '@/components/speech-reference-preview'
import type { TtsGovernanceWorkbenchDto } from '@/components/tts-provider-governance-panel'
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentMedia,
  AttachmentTitle,
} from '@/components/ui/attachment'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoadingButton } from '@/components/ui/loading-button'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { adminFetch } from '@/modules/auth/admin-fetch'
import {
  type SpeechPreset,
  speechPresetForAdapter,
  speechPresetModels,
  speechPresets,
} from '@/modules/content/tts/speech-presets'

type Provider = TtsGovernanceWorkbenchDto['providers'][number]
type Voice = TtsGovernanceWorkbenchDto['voices'][number]

export function SpeechProviderIcon({ preset }: { preset: SpeechPreset }) {
  return preset.id === 'local' ? (
    <Server className="size-5 shrink-0" aria-hidden="true" />
  ) : (
    <Image
      src={`/provider-icons/${preset.icon}`}
      alt=""
      width={24}
      height={24}
      className="size-6 shrink-0"
    />
  )
}

function ReferenceUpload({
  voice,
  onBusy,
  preset,
  providerVersionId,
  active,
  optional = false,
}: {
  voice?: Voice
  onBusy: (busy: boolean) => void
  preset: SpeechPreset
  providerVersionId?: string
  active: boolean
  optional?: boolean
}) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const chooseButton = useRef<HTMLButtonElement>(null)
  const audio = useRef<HTMLAudioElement>(null)
  const request = useRef<AbortController | null>(null)
  const [reference, setReference] = useState(voice?.reference ?? null)
  const [uploadingFile, setUploadingFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [previewVersion, setPreviewVersion] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (!active) audio.current?.pause()
  }, [active])

  async function upload(file: File) {
    setError('')
    if (!file.size || file.size > 7 * 1024 * 1024 || !/\.(wav|mp3)$/iu.test(file.name)) {
      setError('请选择 7 MB 以内的 WAV 或 MP3 文件')
      return
    }
    audio.current?.pause()
    setPlaying(false)
    const controller = new AbortController()
    request.current = controller
    setUploadingFile(file)
    setBusy(true)
    onBusy(true)
    try {
      const response = await adminFetch('/dashboard/tts-references', {
        method: 'POST',
        headers: {
          'Content-Type': /\.wav$/iu.test(file.name) ? 'audio/wav' : 'audio/mpeg',
          'X-File-Name': encodeURIComponent(file.name),
        },
        body: file,
        signal: controller.signal,
      })
      const result = await response.json()
      if (!response.ok || typeof result.id !== 'string')
        throw new Error(typeof result.error === 'string' ? result.error : '上传失败，请重试')
      setReference(result)
      setPreviewVersion((version) => version + 1)
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : '上传失败，请重试')
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setUploadingFile(null)
        setBusy(false)
        onBusy(false)
      }
    }
  }

  const fileName = uploadingFile?.name ?? reference?.fileName
  return (
    <div className="grid gap-3">
      <label htmlFor={id} className="text-sm">
        参考音频
      </label>
      <Input
        ref={input}
        id={id}
        type="file"
        accept="audio/wav,audio/mpeg,.wav,.mp3"
        className="sr-only"
        required={!optional && !reference}
        disabled={busy || previewing}
        aria-invalid={Boolean(error)}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        onInvalid={(event) => {
          event.preventDefault()
          setError('请上传参考音频')
          chooseButton.current?.focus()
        }}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void upload(file)
        }}
      />
      <input type="hidden" name="referenceAssetId" value={reference?.id ?? ''} />
      {fileName ? (
        <Attachment state={busy ? 'uploading' : 'done'} className="w-full">
          <AttachmentMedia>
            <Music aria-hidden="true" />
          </AttachmentMedia>
          <AttachmentContent>
            <AttachmentTitle title={fileName}>{fileName}</AttachmentTitle>
            <AttachmentDescription role="status">
              {busy
                ? '正在上传并检查…'
                : reference
                  ? `${(reference.durationMs / 1000).toFixed(1)} 秒`
                  : null}
            </AttachmentDescription>
          </AttachmentContent>
          <AttachmentActions>
            <AttachmentAction
              type="button"
              size="sm"
              disabled={busy || previewing || !reference}
              aria-label={playing ? '暂停参考音频' : '试听参考音频'}
              onClick={async () => {
                const player = audio.current
                if (!player) return
                if (playing) {
                  player.pause()
                  return
                }
                setError('')
                try {
                  await player.play()
                } catch {
                  setError('音频播放失败，请重新试听')
                }
              }}
            >
              {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
              {playing ? '暂停' : '试听'}
            </AttachmentAction>
            <AttachmentAction
              ref={chooseButton}
              type="button"
              size="sm"
              disabled={busy || previewing}
              onClick={() => input.current?.click()}
            >
              替换
            </AttachmentAction>
            <AttachmentAction
              type="button"
              size="sm"
              disabled={busy || previewing}
              onClick={() => {
                audio.current?.pause()
                setPlaying(false)
                setReference(null)
                setError('')
                if (input.current) input.current.value = ''
              }}
            >
              移除
            </AttachmentAction>
          </AttachmentActions>
        </Attachment>
      ) : (
        <Button
          ref={chooseButton}
          type="button"
          variant="outline"
          className="justify-self-start"
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden="true" data-icon="inline-start" />
          上传参考音频
        </Button>
      )}
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        WAV 或 MP3，最多 7 MB、60 秒。
      </p>
      {active && reference && preset.instantReferencePreview ? (
        <SpeechReferencePreview
          key={`${reference.id}-${previewVersion}`}
          preset={preset}
          providerVersionId={providerVersionId}
          referenceAssetId={reference.id}
          disabled={busy}
          onBusy={(value) => {
            setPreviewing(value)
            onBusy(value)
          }}
          onBeforePreview={() => audio.current?.pause()}
          referencePlaying={playing}
        />
      ) : null}
      {reference ? (
        // biome-ignore lint/a11y/useMediaCaption: This previews an operator-supplied voice reference without a transcript.
        <audio
          key={reference.id}
          ref={audio}
          preload="metadata"
          aria-label="参考音频试听"
          className="hidden"
          src={`/dashboard/tts-references?id=${reference.id}`}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => {
            setPlaying(false)
            setError('音频读取失败，请替换文件或重新上传')
          }}
        />
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function SpeechVoiceFields({
  preset,
  voice,
  onBusy,
  providerVersionId,
  optional = false,
  autoFocus = false,
}: {
  preset: SpeechPreset
  voice?: Voice
  onBusy: (busy: boolean) => void
  providerVersionId?: string
  /** Leaving every field empty adds no voice (the edit drawer). */
  optional?: boolean
  autoFocus?: boolean
}) {
  const id = useId()
  const [mode, setMode] = useState<'direct' | 'reference'>(voice?.mode ?? 'direct')
  const models = speechPresetModels(preset, mode)
  const [model, setModel] = useState(voice?.synthesisModel ?? models[0] ?? '')
  return (
    <div className="grid gap-5">
      <input type="hidden" name="mode" value={mode} />
      <label className="grid gap-1.5 text-sm" htmlFor={`${id}-name`}>
        音色名称
        <Input
          id={`${id}-name`}
          name="voiceName"
          defaultValue={voice?.displayName}
          placeholder={optional ? '留空则不新增音色' : '例如：美式青年音'}
          maxLength={120}
          required={!optional}
          autoFocus={autoFocus}
        />
      </label>
      {models.length > 1 ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm">型号</legend>
          <input type="hidden" name="synthesisModel" value={model} />
          <RadioGroup
            name={`${id}-model`}
            value={model}
            onValueChange={(value) => setModel(String(value))}
            className="flex flex-wrap gap-x-5 gap-y-2"
          >
            {models.map((value) => (
              <label
                key={value}
                htmlFor={`${id}-model-${value}`}
                className="flex items-center gap-2 text-sm"
              >
                <RadioGroupItem id={`${id}-model-${value}`} value={value} />
                {value}
              </label>
            ))}
          </RadioGroup>
        </fieldset>
      ) : null}
      {preset.reference ? (
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm">音色来源</legend>
          <RadioGroup
            name={`${id}-mode`}
            value={mode}
            onValueChange={(value) => setMode(value as 'direct' | 'reference')}
            className="flex flex-wrap gap-x-5 gap-y-2"
          >
            {(['direct', 'reference'] as const).map((value) => (
              <label
                key={value}
                htmlFor={`${id}-${value}`}
                className="flex items-center gap-2 text-sm"
              >
                <RadioGroupItem id={`${id}-${value}`} value={value} />
                {value === 'direct' ? '直接使用' : '参考音频克隆'}
              </label>
            ))}
          </RadioGroup>
        </fieldset>
      ) : null}
      <fieldset hidden={mode !== 'direct'} disabled={mode !== 'direct'} className="space-y-2">
        <label htmlFor={`${id}-supplier`} className="grid gap-1.5 text-sm">
          音色 ID
          <Input
            id={`${id}-supplier`}
            name="supplierVoiceId"
            defaultValue={voice?.mode === 'direct' ? voice.supplierVoiceId : ''}
            placeholder={preset.id === 'local' ? 'en-us-neutral-v1' : '服务中已有的音色 ID'}
            maxLength={240}
            required={!optional}
          />
        </label>
        <p className="text-sm text-muted-foreground">可填写预设音色，或已在服务中创建的音色。</p>
      </fieldset>
      {preset.reference ? (
        <fieldset
          hidden={mode !== 'reference'}
          disabled={mode !== 'reference'}
          className="space-y-3"
        >
          <ReferenceUpload
            voice={voice}
            onBusy={onBusy}
            preset={preset}
            providerVersionId={providerVersionId}
            active={mode === 'reference'}
            optional={optional}
          />
          {preset.referenceText ? (
            <label className="grid gap-1.5 text-sm" htmlFor={`${id}-reference-text`}>
              参考原文
              <Textarea
                id={`${id}-reference-text`}
                name="referenceText"
                defaultValue={voice?.referenceText ?? ''}
                placeholder="参考音频里说的那句话"
                maxLength={500}
                rows={3}
                required={!optional}
              />
            </label>
          ) : null}
          {preset.id === 'qwen' ? (
            <p className="text-sm text-muted-foreground">保存后自动准备音色，就绪后可用于生成。</p>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  )
}

function ConnectionFields({ preset, provider }: { preset: SpeechPreset; provider?: Provider }) {
  const id = useId()
  const [authType, setAuthType] = useState('api-password')
  return (
    <div className="grid gap-5">
      <input type="hidden" name="presetId" value={preset.id} />
      <label className="grid gap-1.5 text-sm" htmlFor={`${id}-remark`}>
        连接备注<span className="sr-only">（可选）</span>
        <Input
          id={`${id}-remark`}
          name="remark"
          maxLength={120}
          defaultValue={provider?.remark ?? ''}
          placeholder="可选，用于区分账号或主机"
        />
      </label>
      {preset.id === 'qwen' ? (
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-workspace`}>
          工作空间 ID
          <Input
            id={`${id}-workspace`}
            name="workspace"
            defaultValue={provider ? new URL(provider.baseUrl).hostname.split('.')[0] : ''}
            required
            autoComplete="off"
          />
          <span className="text-muted-foreground">北京地域工作空间，连接地址自动填写。</span>
        </label>
      ) : preset.id === 'local' ? (
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-url`}>
          服务地址
          <Input
            id={`${id}-url`}
            name="baseUrl"
            type="url"
            defaultValue={provider?.baseUrl ?? ''}
            placeholder="https://tts.example.com"
            required
          />
        </label>
      ) : (
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-url`}>
          服务地址
          <Input id={`${id}-url`} value={preset.baseUrl} readOnly />
        </label>
      )}
      {preset.id === 'tencent' ? (
        <fieldset className="space-y-4">
          <legend className="mb-3 text-sm font-medium">访问凭证</legend>
          <label className="grid gap-1.5 text-sm" htmlFor={`${id}-secret-id`}>
            SecretId
            <Input id={`${id}-secret-id`} name="secretId" autoComplete="off" required={!provider} />
          </label>
          <label className="grid gap-1.5 text-sm" htmlFor={`${id}-secret-key`}>
            SecretKey
            <Input
              id={`${id}-secret-key`}
              name="secretKey"
              type="password"
              autoComplete="new-password"
              required={!provider}
            />
          </label>
          <label className="grid gap-1.5 text-sm" htmlFor={`${id}-region`}>
            地域
            <Input id={`${id}-region`} name="region" placeholder="ap-guangzhou" />
          </label>
          {provider ? (
            <p className="text-sm text-muted-foreground">
              凭证全部留空即保留；更新时请同时填写 SecretId 和 SecretKey。
            </p>
          ) : null}
        </fieldset>
      ) : preset.id === 'iflytek' ? (
        <fieldset className="space-y-4">
          <legend className="mb-3 text-sm font-medium">访问凭证</legend>
          <RadioGroup
            aria-label="讯飞鉴权方式"
            value={authType}
            onValueChange={(value) => setAuthType(String(value))}
            name="authType"
            className="flex flex-wrap gap-4"
          >
            {['api-password', 'hmac'].map((value) => (
              <label
                htmlFor={`${id}-${value}`}
                key={value}
                className="flex items-center gap-2 text-sm"
              >
                <RadioGroupItem id={`${id}-${value}`} value={value} />
                {value === 'hmac' ? 'HMAC' : 'API Password'}
              </label>
            ))}
          </RadioGroup>
          <label className="grid gap-1.5 text-sm" htmlFor={`${id}-appid`}>
            App ID
            <Input id={`${id}-appid`} name="appId" autoComplete="off" required={!provider} />
          </label>
          {authType === 'api-password' ? (
            <label className="grid gap-1.5 text-sm" htmlFor={`${id}-api-password`}>
              API Password
              <Input
                id={`${id}-api-password`}
                name="apiPassword"
                type="password"
                autoComplete="new-password"
                required={!provider}
              />
            </label>
          ) : (
            <>
              <label className="grid gap-1.5 text-sm" htmlFor={`${id}-api-key`}>
                API Key
                <Input
                  id={`${id}-api-key`}
                  name="apiKey"
                  type="password"
                  autoComplete="new-password"
                  required={!provider}
                />
              </label>
              <label className="grid gap-1.5 text-sm" htmlFor={`${id}-api-secret`}>
                API Secret
                <Input
                  id={`${id}-api-secret`}
                  name="apiSecret"
                  type="password"
                  autoComplete="new-password"
                  required={!provider}
                />
              </label>
            </>
          )}
          {provider ? (
            <p className="text-sm text-muted-foreground">
              凭证全部留空即保留；更新时请填写所选鉴权方式的完整凭证。
            </p>
          ) : null}
        </fieldset>
      ) : (
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-credentials`}>
          访问凭证
          <Input
            id={`${id}-credentials`}
            name="credentials"
            type="password"
            autoComplete="new-password"
            required={!provider}
            placeholder={
              provider
                ? '留空保留现有凭证'
                : preset.id === 'local'
                  ? 'TTS_API_KEY，至少 32 位'
                  : 'API Key'
            }
          />
        </label>
      )}
    </div>
  )
}

/**
 * The one speech-service drawer. Creating picks a vendor and registers the first voice; editing
 * keeps the vendor, saves the connection and can add one more voice in the same save.
 */
export function SpeechConnectionForm({
  focusNewVoice = false,
  provider,
  state,
  formAction,
  pending,
}: CrudSheetFormContext & {
  focusNewVoice?: boolean
  provider?: Provider
}) {
  const [selected, setSelected] = useState(
    speechPresetForAdapter(provider?.adapterKey ?? '')?.id ?? 'mimo',
  )
  const [uploading, setUploading] = useState(false)
  if (provider && !speechPresetForAdapter(provider.adapterKey))
    return (
      <p className="p-4 text-sm text-muted-foreground">该连接暂不支持预设表单，请保留现有配置。</p>
    )
  return (
    <SheetForm
      action={formAction}
      disabled={pending || uploading}
      actions={
        <LoadingButton type="submit" loading={pending} disabled={uploading}>
          {provider ? '保存' : '保存语音服务'}
        </LoadingButton>
      }
    >
      {provider ? null : (
        <ProviderVendorCards
          options={speechPresets.map((preset) => ({
            id: preset.id,
            name: preset.name,
            icon: <SpeechProviderIcon preset={preset} />,
          }))}
          value={selected}
          onValueChange={setSelected}
          disabled={uploading}
        />
      )}
      {speechPresets.map((preset) => (
        <fieldset
          key={preset.id}
          hidden={selected !== preset.id}
          disabled={selected !== preset.id}
          className="space-y-6"
        >
          <section className="space-y-4" aria-label="连接设置">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              {provider ? <SpeechProviderIcon preset={preset} /> : null}
              {provider ? preset.name : '连接设置'}
            </h3>
            <ConnectionFields preset={preset} provider={provider} />
          </section>
          {!provider ? (
            <section className="space-y-4 border-t pt-5" aria-label="首个音色">
              <h3 className="text-sm font-semibold">首个音色</h3>
              <SpeechVoiceFields preset={preset} onBusy={setUploading} />
            </section>
          ) : selected !== preset.id ? null : (
            <section className="space-y-4 border-t pt-5" aria-label="新增音色">
              <h3 className="text-sm font-semibold">新增音色</h3>
              <SpeechVoiceFields
                preset={preset}
                onBusy={setUploading}
                providerVersionId={provider.id}
                optional
                autoFocus={focusNewVoice}
              />
            </section>
          )}
        </fieldset>
      ))}
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </SheetForm>
  )
}

export function SpeechVoiceForm({
  preset,
  voice,
  state,
  formAction,
  pending,
  providerVersionId,
}: CrudSheetFormContext & { preset: SpeechPreset; voice?: Voice; providerVersionId?: string }) {
  const [uploading, setUploading] = useState(false)
  return (
    <SheetForm
      action={formAction}
      disabled={pending || uploading}
      actions={
        <LoadingButton type="submit" loading={pending} disabled={uploading}>
          保存音色
        </LoadingButton>
      }
    >
      <SpeechVoiceFields
        preset={preset}
        voice={voice}
        providerVersionId={providerVersionId}
        onBusy={setUploading}
      />
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </SheetForm>
  )
}
