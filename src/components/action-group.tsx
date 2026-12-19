import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** 操作顺序与键盘顺序一致：辅助操作、主操作、危险操作、更多菜单。 */
export function ActionGroup({
  secondary,
  primary,
  destructive,
  menu,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'children'> & {
  secondary?: ReactNode
  primary?: ReactNode
  destructive?: ReactNode
  menu?: ReactNode
}) {
  return (
    <div
      data-slot="action-group"
      className={cn(
        'flex min-w-0 flex-wrap items-center justify-end gap-4 md:gap-2 pointer-coarse:gap-4',
        className,
      )}
      {...props}
    >
      {secondary}
      {primary}
      {destructive}
      {menu}
    </div>
  )
}
