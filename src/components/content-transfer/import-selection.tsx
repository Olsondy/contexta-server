'use client'

import { useRouter } from 'next/navigation'
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useState,
  useTransition,
} from 'react'
import {
  beginContentCheckAction,
  confirmContentImportAction,
  prepareContentImportAction,
  readContentImportPlanAction,
  resumeContentImportAction,
} from '@/app/dashboard/actions/content-import'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { type ImportCounts, importRunPath } from '@/modules/content-transfer/import-run-contracts'

type Selection = {
  chosen: Set<string>
  forced: Record<string, string[]>
  toggleBook(code: string, value: boolean): void
  toggleWord(code: string, id: string, value: boolean): void
}

const ImportSelection = createContext<Selection | null>(null)

export function ImportSelectionForm({
  packageId,
  eligible,
  children,
}: {
  packageId: string
  eligible: string[]
  children: ReactNode
}) {
  const [chosen, setChosen] = useState(new Set(eligible))
  const [forced, setForced] = useState<Record<string, string[]>>({})
  const selection: Selection = {
    chosen,
    forced,
    toggleBook(code, value) {
      setChosen((previous) => {
        const next = new Set(previous)
        if (value) next.add(code)
        else next.delete(code)
        return next
      })
    },
    toggleWord(code, id, value) {
      setForced((previous) => ({
        ...previous,
        [code]: value
          ? [...(previous[code] ?? []), id]
          : (previous[code] ?? []).filter((word) => word !== id),
      }))
    },
  }
  return (
    <ImportSelection.Provider value={selection}>
      {children}
      <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-background p-3">
        <span className="text-sm tabular-nums">已选 {chosen.size} 本</span>
        <ConfirmImport packageId={packageId} />
      </div>
    </ImportSelection.Provider>
  )
}

export function ImportBookCheckbox({
  code,
  name,
  completed,
}: {
  code: string
  name: string
  completed: boolean
}) {
  const selection = useContext(ImportSelection)
  if (!selection) return null
  return (
    <Checkbox
      aria-label={`勾选导入${name}`}
      disabled={completed}
      checked={completed || selection.chosen.has(code)}
      onCheckedChange={(value) => selection.toggleBook(code, value)}
    />
  )
}

export function ForceImportWord({ code, id, lemma }: { code: string; id: string; lemma: string }) {
  const selection = useContext(ImportSelection)
  const labelId = useId()
  if (!selection) return null
  return (
    <label className="flex items-center gap-2 text-sm" htmlFor={labelId}>
      <Checkbox
        id={labelId}
        aria-label={`仍要导入 ${lemma}`}
        disabled={!selection.chosen.has(code)}
        checked={selection.chosen.has(code) && selection.forced[code]?.includes(id) === true}
        onCheckedChange={(value) => selection.toggleWord(code, id, value)}
      />
      仍要导入
    </label>
  )
}

function ConfirmImport({ packageId }: { packageId: string }) {
  const router = useRouter()
  const selection = useContext(ImportSelection)
  const [open, setOpen] = useState(false)
  const [planId, setPlanId] = useState('')
  const [plan, setPlan] = useState<ImportCounts>()
  const [error, setError] = useState('')
  const [outdated, setOutdated] = useState(false)
  const [confirming, transition] = useTransition()
  useEffect(() => {
    if (!open || !planId) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      try {
        const result = await readContentImportPlanAction(packageId, planId)
        if (cancelled) return
        if (result.data?.status === 'pending' || result.data?.status === 'running') {
          timer = setTimeout(poll, 1000)
        } else if (result.data?.status === 'succeeded' && result.data.totals) {
          setPlan(result.data.totals)
        } else {
          setError(result.error ?? result.data?.reason ?? '无法计算所选范围，请重试。')
          setOutdated(result.data?.needsPreview === true)
        }
      } catch {
        if (!cancelled) setError('无法读取确认结果，请重试。')
      }
    }
    void poll()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [open, packageId, planId])
  if (!selection) return null
  const chosen = [...selection.chosen]
  function prepare() {
    setPlanId('')
    setPlan(undefined)
    setError('')
    setOutdated(false)
    if (!selection) return
    const input = chosen.map((code) => ({ code, forceRevisionIds: selection.forced[code] ?? [] }))
    transition(async () => {
      try {
        const result = await prepareContentImportAction(packageId, input)
        if (result.data) setPlanId(result.data.runId)
        else setError(result.error)
      } catch {
        setError('无法计算所选范围，请重试。')
      }
    })
  }
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (confirming && !next) return
        setOpen(next)
        if (next) prepare()
      }}
    >
      <AlertDialogTrigger render={<Button disabled={!chosen.length} />}>
        确认导入
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>确认导入 {chosen.length} 本词本</AlertDialogTitle>
          <AlertDialogDescription>
            写入所选词本的成员、内容和音频。已激活的 Release 保持不变。
          </AlertDialogDescription>
        </AlertDialogHeader>
        {plan ? (
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-2 text-sm tabular-nums">
            <dt>新增内容</dt>
            <dd>{plan.added}</dd>
            <dt>更新内容</dt>
            <dd>{plan.updated}</dd>
            <dt>进入审核</dt>
            <dd>{plan.review}</dd>
            <dt>加入词本</dt>
            <dd>{plan.members}</dd>
            <dt>替换音频</dt>
            <dd>{plan.replaced}</dd>
            <dt>新增音频</dt>
            <dd>{plan.filled}</dd>
            <dt>跳过内容</dt>
            <dd>{plan.skipped}</dd>
          </dl>
        ) : (
          !error && (
            <p role="status" className="text-sm">
              正在计算所选词本的变更…
            </p>
          )
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={confirming}>返回预览</AlertDialogCancel>
          {outdated ? (
            <AlertDialogAction
              disabled={confirming}
              onClick={() =>
                transition(async () => {
                  try {
                    const result = await beginContentCheckAction(packageId)
                    if (!result.data) {
                      setError(result.error)
                      return
                    }
                    setOpen(false)
                    router.refresh()
                  } catch {
                    setError('暂时无法重新对比，请重试。')
                  }
                })
              }
            >
              {confirming ? '正在开始…' : '重新对比'}
            </AlertDialogAction>
          ) : (
            <AlertDialogAction
              disabled={!plan || confirming}
              onClick={() =>
                transition(async () => {
                  try {
                    const result = await confirmContentImportAction(packageId, planId)
                    if (!result.data) {
                      setError(result.error)
                      return
                    }
                    setOpen(false)
                    router.push(importRunPath(packageId))
                  } catch {
                    setError('暂时无法开始导入，请重试。')
                  }
                })
              }
            >
              {confirming && plan ? '正在开始…' : '开始导入'}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ResumeImport({ packageId }: { packageId: string }) {
  const router = useRouter()
  const [error, setError] = useState('')
  const [pending, transition] = useTransition()
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        disabled={pending}
        onClick={() =>
          transition(async () => {
            try {
              const result = await resumeContentImportAction(packageId)
              setError(result.error ?? '')
              if (result.data) router.refresh()
            } catch {
              setError('暂时无法继续导入，请重试。')
            }
          })
        }
      >
        继续导入剩余词本
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}
