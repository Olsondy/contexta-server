import type { ComponentProps, ReactNode } from 'react'
import { SheetFooter } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

/** 只有正文滚动，标题和底部操作区保持在抽屉的可见范围。 */
export function SheetBody({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sheet-body"
      className={cn('min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4', className)}
      {...props}
    />
  )
}

export function SheetActions({ className, ...props }: ComponentProps<'div'>) {
  return (
    <SheetFooter
      className={cn(
        'shrink-0 flex-row flex-wrap items-center justify-end gap-4 border-t bg-popover p-4 [padding-bottom:max(1rem,env(safe-area-inset-bottom))] md:gap-2 pointer-coarse:gap-4',
        className,
      )}
      {...props}
    />
  )
}

/** 保留原生 form/fieldset 语义，字段与固定操作区属于同一个表单。 */
export function SheetForm({
  children,
  actions,
  disabled,
  className,
  bodyClassName,
  ...props
}: ComponentProps<'form'> & {
  actions: ReactNode
  disabled?: boolean
  bodyClassName?: string
}) {
  return (
    <form
      className={cn('flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden', className)}
      {...props}
    >
      <fieldset disabled={disabled} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <SheetBody className={cn('space-y-5', bodyClassName)}>{children}</SheetBody>
        {actions ? <SheetActions>{actions}</SheetActions> : null}
      </fieldset>
    </form>
  )
}
