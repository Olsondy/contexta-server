'use client'

import { useActionState } from 'react'
import type { ContentActionState } from '@/app/dashboard/actions/content'
import { SheetForm } from '@/components/sheet-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { LoadingButton } from '@/components/ui/loading-button'
import { Textarea } from '@/components/ui/textarea'

export function RevisionContentEditor({
  action,
  modules,
}: {
  action: (state: ContentActionState, formData: FormData) => Promise<ContentActionState>
  modules: unknown[]
}) {
  const [state, formAction, pending] = useActionState(action, {})
  return (
    <SheetForm
      action={formAction}
      actions={
        <LoadingButton type="submit" loading={pending} loadingLabel="校验并保存中…">
          校验并保存
        </LoadingButton>
      }
    >
      <div>
        <h2 className="font-semibold">编辑结构化内容</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          保存时会校验完整内容、重新计算哈希并原子重建题目投影。原始生成记录不会改变。
        </p>
      </div>
      <Textarea
        name="content"
        aria-label="Revision 内容模块 JSON"
        className="min-h-96 font-mono text-sm"
        defaultValue={JSON.stringify({ modules }, null, 2)}
        required
      />
      {state.error || state.success ? (
        <Alert variant={state.error ? 'destructive' : 'default'}>
          <AlertDescription>{state.error ?? state.success}</AlertDescription>
        </Alert>
      ) : null}
    </SheetForm>
  )
}
