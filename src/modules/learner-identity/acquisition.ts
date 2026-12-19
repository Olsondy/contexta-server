import { shareChallengeTokenPattern } from '@/modules/share-challenges/domain'

/**
 * First-touch acquisition source recorded once when a learner account is created (ADR 0103).
 * Values come from the WeChat launch options and are untrusted, so anything unusable is dropped
 * instead of failing sign-in.
 */
export type AcquisitionSource = {
  scene: number | null
  channel: string | null
  /** Token of the single-question challenge whose link opened the app; unknown tokens are dropped. */
  shareToken: string | null
}

export const acquisitionChannelPattern = /^[a-z0-9-]{1,32}$/u

export function normalizeAcquisitionSource(
  raw: { scene?: number; channel?: string; shareToken?: string } | undefined,
): AcquisitionSource | null {
  if (!raw) return null
  const scene =
    typeof raw.scene === 'number' &&
    Number.isInteger(raw.scene) &&
    raw.scene > 0 &&
    raw.scene < 100_000
      ? raw.scene
      : null
  const channel =
    typeof raw.channel === 'string' && acquisitionChannelPattern.test(raw.channel)
      ? raw.channel
      : null
  const shareToken =
    typeof raw.shareToken === 'string' && shareChallengeTokenPattern.test(raw.shareToken)
      ? raw.shareToken
      : null
  return scene === null && channel === null && shareToken === null
    ? null
    : { scene, channel, shareToken }
}

/** Common WeChat launch scenes shown by name in the operational overview; others show the number. */
export const wechatSceneNames: Readonly<Record<number, string>> = {
  1001: '发现页小程序入口',
  1005: '微信首页搜索',
  1006: '发现页小程序搜索',
  1007: '单聊消息卡片',
  1008: '群聊消息卡片',
  1011: '扫描二维码',
  1012: '长按识别二维码',
  1013: '相册二维码',
  1035: '公众号菜单',
  1037: '其他小程序打开',
  1047: '扫描小程序码',
  1048: '长按识别小程序码',
  1049: '相册小程序码',
  1053: '搜一搜结果',
  1058: '公众号文章',
  1089: '聊天主界面下拉',
  1104: '我的小程序',
  1145: '发现页小程序',
  1154: '朋友圈单页模式',
  1194: 'URL Link',
}
