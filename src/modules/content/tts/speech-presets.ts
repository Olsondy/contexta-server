import { fishAudioModels } from './fish-audio-models'

/**
 * Code-owned protocol/model presets. Never discover capabilities from a model name.
 * `models` lists the models an operator may choose between (ADR 0111); otherwise the
 * single direct/reference model applies. `referencePerRequest` sends the reference audio
 * with every synthesis instead of enrolling a supplier voice; `referenceText` asks for
 * what the reference audio says.
 */
export const speechPresets = [
  {
    id: 'mimo',
    name: '小米 MiMo',
    adapterKey: 'mimo-tts',
    icon: 'xiaomi.svg',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    reference: true,
    instantReferencePreview: true,
    directModel: 'mimo-v2.5-tts',
    referenceModel: 'mimo-v2.5-tts-voiceclone',
    models: null,
    referencePerRequest: true,
    referenceText: false,
  },
  {
    id: 'fish',
    name: 'Fish Audio',
    adapterKey: 'fish-audio-tts',
    icon: 'fishaudio.svg',
    baseUrl: 'https://api.fish.audio',
    reference: true,
    instantReferencePreview: true,
    directModel: 's3-pro-free',
    referenceModel: 's3-pro-free',
    models: fishAudioModels,
    referencePerRequest: true,
    referenceText: true,
  },
  {
    id: 'qwen',
    name: '阿里云 Qwen',
    adapterKey: 'qwen-audio-tts',
    icon: 'qwen.svg',
    baseUrl: '',
    reference: true,
    instantReferencePreview: false,
    directModel: 'qwen-audio-3.1-tts-flash',
    referenceModel: 'qwen-audio-3.1-tts-flash',
    models: null,
    referencePerRequest: false,
    referenceText: false,
  },
  {
    id: 'local',
    name: '本地语音服务',
    adapterKey: 'contexta-tts-provider',
    icon: 'local.svg',
    baseUrl: '',
    reference: false,
    instantReferencePreview: false,
    directModel: null,
    referenceModel: null,
    models: null,
    referencePerRequest: false,
    referenceText: false,
  },
  {
    id: 'tencent',
    name: '腾讯云',
    adapterKey: 'tencent-cloud-tts',
    icon: 'tencent.svg',
    baseUrl: 'https://tts.tencentcloudapi.com',
    reference: false,
    instantReferencePreview: false,
    directModel: null,
    referenceModel: null,
    models: null,
    referencePerRequest: false,
    referenceText: false,
  },
  {
    id: 'iflytek',
    name: '讯飞',
    adapterKey: 'iflytek-webapi',
    icon: 'iflytek.svg',
    baseUrl: 'wss://tts-api.xfyun.cn/v2/tts',
    reference: false,
    instantReferencePreview: false,
    directModel: null,
    referenceModel: null,
    models: null,
    referencePerRequest: false,
    referenceText: false,
  },
] as const

export type SpeechPreset = (typeof speechPresets)[number]
export type SpeechPresetId = SpeechPreset['id']
export function speechPresetForAdapter(adapterKey: string) {
  return speechPresets.find((preset) => preset.adapterKey === adapterKey)
}

/** Models a voice of this preset may freeze, the default first. */
export function speechPresetModels(
  preset: SpeechPreset,
  mode: 'direct' | 'reference',
): readonly string[] {
  if (preset.models) return preset.models
  const model = mode === 'reference' ? preset.referenceModel : preset.directModel
  return model ? [model] : []
}

export function speechPresetBaseUrl(
  preset: SpeechPreset,
  options: { workspace?: string; baseUrl?: string },
) {
  if (preset.id === 'local') return options.baseUrl ?? ''
  if (preset.id === 'qwen') {
    const workspace = options.workspace?.trim()
    if (!workspace || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,100}$/u.test(workspace))
      throw new Error('请填写阿里云工作空间 ID')
    return `https://${workspace}.cn-beijing.maas.aliyuncs.com/api/v1`
  }
  return preset.baseUrl
}

export function assertCloudSpeechUrl(adapterKey: string, baseUrl: string) {
  const url = new URL(baseUrl)
  const valid =
    adapterKey === 'mimo-tts'
      ? url.origin === 'https://api.xiaomimimo.com' && url.pathname === '/v1'
      : url.protocol === 'https:' &&
        /^[a-zA-Z0-9][a-zA-Z0-9-]*\.cn-beijing\.maas\.aliyuncs\.com$/u.test(url.hostname) &&
        url.pathname === '/api/v1'
  if (!valid || url.username || url.password || url.search || url.hash || url.port)
    throw new Error('语音服务地址与供应商预设不一致')
}
