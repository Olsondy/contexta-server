import type { Metadata } from 'next'
import {
  addPushTargetAction,
  removePushTargetAction,
  rotatePushKeyAction,
  testPushTargetAction,
} from '@/app/dashboard/actions/content-push'
import { AlertConfirmButton, ConfirmActionButton } from '@/components/action-buttons'
import { ExportBackLink } from '@/components/content-transfer/export-display'
import { PushActionForm } from '@/components/content-transfer/push-action-form'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Heading } from '@/components/ui/heading'
import { Input } from '@/components/ui/input'
import { requireContentExportActor } from '@/modules/content-transfer/admin-entry'
import { exportHistoryPath } from '@/modules/content-transfer/contracts'
import { pushErrorMessages } from '@/modules/content-transfer/push-contracts'
import { readPushSettings } from '@/modules/content-transfer/push-settings'

export const metadata: Metadata = { title: '推送设置' }

export default async function PushSettingsPage() {
  const { sender, targets, configured } = await readPushSettings(await requireContentExportActor())
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href={exportHistoryPath}>返回内容导出</ExportBackLink>
      <Heading as="h1" title="推送设置" />
      <Card>
        <CardHeader>
          <CardTitle>推送密钥</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {!configured && (
            <Alert>
              <AlertDescription>{pushErrorMessages.encryption}</AlertDescription>
            </Alert>
          )}
          {sender ? (
            <>
              <Field>
                <FieldLabel htmlFor="sender-public-key">公钥（复制到目标服务器登记）</FieldLabel>
                <Input
                  id="sender-public-key"
                  readOnly
                  value={sender.publicKey}
                  className="font-mono"
                />
              </Field>
              <AlertConfirmButton
                action={rotatePushKeyAction.bind(null, sender.fingerprint)}
                title="重新生成推送密钥"
                triggerLabel="重新生成密钥"
                description="更换后需要在每台目标服务器登记新公钥。使用旧密钥的推送无法继续，请重新推送。"
                confirmLabel="重新生成"
                confirmVariant="destructive"
                triggerDisabled={!configured}
              />
            </>
          ) : (
            configured && (
              <ConfirmActionButton
                action={rotatePushKeyAction.bind(null, null)}
                label="生成推送密钥"
              />
            )
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>目标服务器</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {targets.length > 0 && (
            <ul className="divide-y">
              {targets.map((target) => (
                <li
                  key={target.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3"
                >
                  <div className="min-w-0">
                    <p className="font-medium">{target.name}</p>
                    <p className="wrap-anywhere text-sm text-muted-foreground">{target.origin}</p>
                  </div>
                  <div className="flex gap-2">
                    <ConfirmActionButton
                      action={testPushTargetAction.bind(null, target.id)}
                      label="测试连接"
                    />
                    <AlertConfirmButton
                      action={removePushTargetAction.bind(null, target.id)}
                      title={`移除「${target.name}」`}
                      triggerLabel="移除"
                      description="此服务器将从推送选项中移除，已有推送记录仍可查看。"
                      confirmLabel="移除服务器"
                      confirmVariant="destructive"
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
          <PushActionForm action={addPushTargetAction} label="添加服务器">
            <Field>
              <FieldLabel htmlFor="push-target-name">名称</FieldLabel>
              <Input id="push-target-name" name="name" required maxLength={80} />
            </Field>
            <Field>
              <FieldLabel htmlFor="push-target-origin">管理端 HTTPS 地址</FieldLabel>
              <Input
                id="push-target-origin"
                name="origin"
                type="url"
                required
                maxLength={300}
                placeholder="https://admin.example.com"
              />
            </Field>
          </PushActionForm>
        </CardContent>
      </Card>
    </div>
  )
}
