import {
  resetLearnerAvatarAction,
  restoreLearnerAction,
  revokeAllLearnerSessionsAction,
  revokeLearnerSessionAction,
  suspendLearnerAction,
} from '@/app/dashboard/actions/learners'
import { AlertConfirmButton } from '@/components/action-buttons'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge, BadgeDot, BadgeLabel } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatDateTime, formatExactDateTime } from '@/lib/format'
import type { AdminLearnerDetail, ClientContext } from '@/modules/learner-identity/contracts'
import { formatNetworkRegion } from '@/modules/learner-identity/network-region'
import {
  learnerAvatarPresetPath,
  learnerCustomAvatarPath,
} from '@/modules/learner-identity/profile'

const eventLabels: Record<string, string> = {
  'learner.account.suspended': '账户停用',
  'learner.account.restored': '账户恢复',
  'learner.session.revoked': '撤销单个会话',
  'learner.sessions.revoked_all': '撤销全部会话',
  'learner.profile.nickname_updated': '修改昵称',
  'learner.profile.avatar_uploaded': '上传头像',
  'learner.profile.avatar_reset': '恢复默认头像',
  'learner.phone.binding_verified': '验证手机号绑定',
}
const platformLabels: Record<ClientContext['platform'], string> = {
  ios: 'iOS',
  android: 'Android',
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  unknown: '未知平台',
}
function channelLabel(channel: 'wechat' | 'qq') {
  return channel === 'wechat' ? '微信小程序' : 'QQ H5'
}
export function runtimeLabel(client: ClientContext) {
  return client.runtime === 'devtools'
    ? `微信开发者工具 · ${platformLabels[client.platform]}`
    : `${platformLabels[client.platform]} 真机`
}
export function learnerDisplayName(learner: Pick<AdminLearnerDetail, 'nickname' | 'status'>) {
  return learner.status === 'closed' ? '已关闭账户' : learner.nickname?.trim() || '未设置昵称'
}

export function LearnerAccountActions({
  learner,
  canManage,
}: {
  learner: AdminLearnerDetail
  canManage: boolean
}) {
  if (!canManage) return null
  if (learner.status === 'active')
    return (
      <AlertConfirmButton
        action={suspendLearnerAction.bind(null, learner.accountId)}
        triggerLabel="停用账户"
        title="停用这个学习者账户？"
        description="停用后所有现有会话立即失效，账户将无法正常登录。请填写不含敏感信息的内部原因。"
        confirmLabel="确认停用"
        confirmVariant="destructive"
        triggerSize="default"
        triggerVariant="destructive"
        notePlaceholder="内部原因（必填）"
        noteRequired
      />
    )
  if (learner.status === 'suspended')
    return (
      <AlertConfirmButton
        action={restoreLearnerAction.bind(null, learner.accountId)}
        triggerLabel="恢复账户"
        title="恢复这个学习者账户？"
        description="恢复不会复活旧会话，学习者需要重新登录。请填写不含敏感信息的内部原因。"
        confirmLabel="确认恢复"
        triggerSize="default"
        confirmVariant="default"
        notePlaceholder="内部原因（必填）"
        noteRequired
      />
    )
  return null
}

function LearnerAvatar({
  learner,
  canManage,
}: {
  learner: AdminLearnerDetail
  canManage: boolean
}) {
  const src = learner.customAvatarId
    ? learnerCustomAvatarPath(learner.customAvatarId)
    : learner.avatarPresetId
      ? learnerAvatarPresetPath(learner.avatarPresetId)
      : null
  return (
    <div className="flex items-center justify-between gap-4 border-b pb-6">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar size="lg">
          {src && <AvatarImage src={src} alt="" />}
          <AvatarFallback>{learnerDisplayName(learner).slice(0, 1)}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">头像</p>
          <p className="mt-1">{learner.customAvatarId ? '自定义头像' : '默认头像'}</p>
        </div>
      </div>
      {canManage && learner.customAvatarId && learner.status !== 'closed' && (
        <AlertConfirmButton
          action={resetLearnerAvatarAction.bind(null, learner.accountId)}
          triggerLabel="恢复默认头像"
          title="恢复这个学员的默认头像？"
          description="学员会改用注册时分配的默认头像，当前头像会被删除。学员之后仍可再次上传。请填写不含敏感信息的内部原因。"
          confirmLabel="确认恢复"
          confirmVariant="destructive"
          triggerSize="default"
          triggerVariant="outline"
          notePlaceholder="内部原因（必填）"
          noteRequired
        />
      )}
    </div>
  )
}

export function LearnerAccountSummary({
  learner,
  canManage,
}: {
  learner: AdminLearnerDetail
  canManage: boolean
}) {
  return (
    <div className="space-y-4">
      {learner.status === 'closurePending' && (
        <Alert>
          <AlertTitle>账户正在等待关闭</AlertTitle>
          <AlertDescription>管理员不能取消关闭；只能由学习者本人完成恢复流程。</AlertDescription>
        </Alert>
      )}
      {learner.status === 'closed' && (
        <Alert>
          <AlertTitle>账户已关闭，不可恢复</AlertTitle>
          <AlertDescription>仅保留账户标识与必要生命周期记录。</AlertDescription>
        </Alert>
      )}
      {learner.status !== 'closed' && <LearnerAvatar learner={learner} canManage={canManage} />}
      <dl className="grid grid-cols-1 gap-5 border-b pb-6 sm:grid-cols-2" aria-label="账户信息">
        {[
          ['登录渠道', learner.loginProviders.map(channelLabel).join('、') || '无有效渠道'],
          ['手机号', learner.maskedPhone ?? '未绑定'],
          [
            '最近认证',
            learner.lastAuthenticatedAt ? formatDateTime(learner.lastAuthenticatedAt) : '无记录',
          ],
          ['创建时间', formatDateTime(learner.createdAt)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-1 wrap-anywhere tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export function LearnerSessionActions({
  learner,
  canManage,
}: {
  learner: AdminLearnerDetail
  canManage: boolean
}) {
  return (
    <>
      {canManage && learner.status !== 'closed' && (
        <AlertConfirmButton
          action={revokeAllLearnerSessionsAction.bind(null, learner.accountId)}
          triggerLabel="撤销全部会话"
          title="撤销全部会话？"
          description="该账户所有设备需要重新认证，账户状态保持不变。请填写不含敏感信息的内部原因。"
          confirmLabel="确认撤销"
          confirmVariant="destructive"
          triggerVariant="destructive"
          triggerSize="default"
          notePlaceholder="内部原因（必填）"
          noteRequired
        />
      )}
    </>
  )
}

export function LearnerSessions({
  learner,
  canManage,
}: {
  learner: AdminLearnerDetail
  canManage: boolean
}) {
  return (
    <section className="space-y-3" aria-label="会话记录">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          最近 {learner.sessions.length} 条会话 · 其中{' '}
          {learner.sessions.filter((item) => item.active).length} 条有效
        </p>
      </div>
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>渠道</TableHead>
              <TableHead>客户端</TableHead>
              <TableHead>登录地</TableHead>
              <TableHead>签发时间</TableHead>
              <TableHead>最近使用</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {learner.sessions.map((session) => (
              <TableRow key={session.id}>
                <TableCell>{channelLabel(session.channel)}</TableCell>
                <TableCell>
                  {session.client ? (
                    <div className="min-w-40 whitespace-normal">
                      <p>{runtimeLabel(session.client)}</p>
                      <p className="mt-1 font-mono text-xs text-muted-foreground wrap-anywhere">
                        版本 {session.client.appVersion} · 实例{' '}
                        {session.client.instanceId.slice(-6).toUpperCase()}
                      </p>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">未记录设备</span>
                  )}
                </TableCell>
                <TableCell>
                  {formatNetworkRegion(session.networkRegion) ?? (
                    <span className="text-muted-foreground">未知</span>
                  )}
                </TableCell>
                <TableCell className="tabular-nums">{formatDateTime(session.issuedAt)}</TableCell>
                <TableCell className="tabular-nums">{formatDateTime(session.lastUsedAt)}</TableCell>
                <TableCell>
                  <Badge variant="status">
                    <BadgeDot tone={session.active ? 'success' : 'neutral'} />
                    <BadgeLabel>
                      {session.active ? '有效' : session.revokedAt ? '已撤销' : '已过期'}
                    </BadgeLabel>
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  {canManage && session.active && learner.status !== 'closed' ? (
                    <AlertConfirmButton
                      action={revokeLearnerSessionAction.bind(null, learner.accountId, session.id)}
                      triggerLabel="撤销"
                      title="撤销这个会话？"
                      description="该设备需要重新认证，其他设备不受影响。请填写不含敏感信息的内部原因。"
                      confirmLabel="确认撤销"
                      confirmVariant="destructive"
                      triggerVariant="destructive"
                      notePlaceholder="内部原因（必填）"
                      noteRequired
                    />
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {!learner.sessions.length && (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                  没有会话记录
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}

export function LearnerEvents({ learner }: { learner: AdminLearnerDetail }) {
  return (
    <section className="space-y-3" aria-label="近期账户记录">
      <p className="text-sm text-muted-foreground">最近 {learner.events.length} 条记录</p>
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>时间</TableHead>
              <TableHead>操作</TableHead>
              <TableHead>执行方</TableHead>
              <TableHead>IP</TableHead>
              <TableHead>内部原因</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {learner.events.map((event) => (
              <TableRow key={event.id}>
                <TableCell className="tabular-nums">
                  {formatExactDateTime(event.occurredAt)}
                </TableCell>
                <TableCell>{eventLabels[event.action] ?? '账户操作'}</TableCell>
                <TableCell>
                  {event.actor === 'admin' ? '管理员' : event.actor === 'learner' ? '学员' : '系统'}
                </TableCell>
                <TableCell className="max-w-56 whitespace-normal font-mono wrap-anywhere">
                  {event.ipAddress ?? <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="min-w-48 max-w-80 whitespace-normal wrap-anywhere text-muted-foreground">
                  {event.internalReason ? (
                    <details className="group">
                      <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
                        <span className="line-clamp-2 group-open:line-clamp-none">
                          {event.internalReason}
                        </span>
                      </summary>
                    </details>
                  ) : (
                    '—'
                  )}
                </TableCell>
              </TableRow>
            ))}
            {!learner.events.length && (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  暂无账户记录
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
