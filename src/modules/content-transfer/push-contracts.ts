import { z } from 'zod'
import { newUploadSchema } from './import-contracts'

export const pushApiPath = '/api/content-transfer'
export const pushWindowSeconds = 300
export const maxPushRequestBytes = 4096
export const exportPushSettingsPath = '/dashboard/wordbooks/export/settings'
export const importPushSettingsPath = '/dashboard/wordbooks/import/keys'

export const pushDeliverySchema = newUploadSchema
  .pick({ filename: true, size: true })
  .extend({
    sourceId: z.uuid(),
    sha256: z.hash('sha256'),
  })
  .strict()

export const pushTargetSchema = z.object({
  name: z.string().trim().min(1).max(80),
  origin: z.string().trim().min(1).max(300),
})

export const pushReceiptSchema = z.object({ packageId: z.uuid() })
export const pushStateSchema = z.object({
  status: z.enum(['uploading', 'received', 'checking', 'ready', 'failed', 'interrupted']),
  uploaded: z.array(z.number().int().min(1).max(10000)).nullable().optional(),
  reason: z.enum(['hash_mismatch', 'check_failed']).optional(),
})

export class ContentPushError extends Error {
  constructor(readonly code: keyof typeof pushErrorMessages) {
    super(pushErrorMessages[code])
  }
}

export const pushErrorMessages = {
  authentication: '目标拒绝了签名。请确认当前公钥已登记且仍有效，并校准两台服务器的时间。',
  expired_signature: '签名已过期。请校准两台服务器的时间。',
  replay: '目标已接收过同一签名请求，请重试。',
  invalid: '目标拒绝了请求参数。',
  public_key: '公钥格式不正确，请从源服务器的推送设置重新复制。',
  key_exists: '此公钥已登记过。已撤销的公钥不能再次使用，请在源服务器重新生成密钥。',
  target_exists: '此服务器已添加。',
  target: '目标服务器地址无效或与其配置不符。',
  unavailable: '暂时无法连接目标服务器或对象存储，请稍后重试。',
  not_found: '目标上的投递不存在或已过期，请重新推送。',
  hash_mismatch: '目标收到的文件与源包 SHA-256 不一致，请重新打包后推送。',
  check_failed: '目标检查未通过，请在目标服务器的导入记录查看问题。',
  check_timeout: '目标仍在检查，请稍后继续查询。',
  interrupted: '目标检查已中断，请在目标服务器重新检查。',
  encryption: '推送需要配置 PROVIDER_SECRET_ENCRYPTION_KEY，初始化后再生成密钥。',
  key_changed: '推送密钥已更换。请在目标登记当前公钥后再次推送。',
  no_key: '请先生成推送密钥，并在目标服务器登记公钥。',
  busy: '此内容包正在推送。',
  package: '找不到完整的导出文件，请重新打包。',
} as const

export const pushHashMismatchReason = '内容包整包校验不符，请重新上传。'

export const pushStatusLabels = {
  pending: '等待推送',
  running: '推送中',
  succeeded: '推送完成',
  failed: '推送失败',
  interrupted: '推送已中断',
  cancelled: '推送已取消',
} as const
