import type { Metadata } from 'next'
import {
  registerReceiverKeyAction,
  revokeReceiverKeyAction,
} from '@/app/dashboard/actions/content-push'
import { AlertConfirmButton } from '@/components/action-buttons'
import { ExportBackLink } from '@/components/content-transfer/export-display'
import { PushActionForm } from '@/components/content-transfer/push-action-form'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Heading } from '@/components/ui/heading'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { formatDateTime } from '@/lib/format'
import { requireContentImportActor } from '@/modules/content-transfer/admin-entry'
import { importHistoryPath } from '@/modules/content-transfer/import-contracts'
import { readReceiverKeys } from '@/modules/content-transfer/push-settings'

export const metadata: Metadata = { title: '接收密钥' }

export default async function ReceiverKeysPage() {
  const keys = await readReceiverKeys(await requireContentImportActor())
  return (
    <div data-slot="admin-page" className="flex min-w-0 flex-col gap-4">
      <ExportBackLink href={importHistoryPath}>返回内容导入</ExportBackLink>
      <Heading as="h1" title="接收密钥" />
      <Card>
        <CardHeader>
          <CardTitle>登记公钥</CardTitle>
        </CardHeader>
        <CardContent>
          <PushActionForm action={registerReceiverKeyAction} label="登记公钥">
            <Field>
              <FieldLabel htmlFor="receiver-key-name">名称</FieldLabel>
              <Input id="receiver-key-name" name="name" required maxLength={80} />
            </Field>
            <Field>
              <FieldLabel htmlFor="receiver-public-key">Ed25519 公钥</FieldLabel>
              <Textarea
                id="receiver-public-key"
                name="publicKey"
                required
                maxLength={512}
                className="font-mono"
              />
            </Field>
          </PushActionForm>
        </CardContent>
      </Card>
      {keys.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>名称与公钥</TableHead>
              <TableHead>最近使用</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {keys.map((key) => (
              <TableRow key={key.id}>
                <TableCell className="max-w-80 whitespace-normal">
                  <p className="font-medium">{key.name}</p>
                  <p className="wrap-anywhere font-mono text-xs text-muted-foreground">
                    {key.publicKey}
                  </p>
                </TableCell>
                <TableCell>{key.lastUsedAt ? formatDateTime(key.lastUsedAt) : '未使用'}</TableCell>
                <TableCell>{key.revokedAt ? '已撤销' : '有效'}</TableCell>
                <TableCell className="text-right">
                  {!key.revokedAt && (
                    <AlertConfirmButton
                      action={revokeReceiverKeyAction.bind(null, key.id)}
                      title={`撤销「${key.name}」`}
                      triggerLabel="撤销"
                      description="撤销后，使用此密钥的服务器不能再推送内容。已接收的内容包仍可打开。"
                      confirmLabel="撤销公钥"
                      confirmVariant="destructive"
                    />
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
