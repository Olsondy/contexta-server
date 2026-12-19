import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function AgentWorkbenchHeader({
  title,
  description,
  taskCenter,
  density = 'default',
  separated = true,
  className,
}: {
  title: string
  description?: string
  taskCenter?: ReactNode
  density?: 'default' | 'compact'
  separated?: boolean
  className?: string
}) {
  return (
    <header className={cn('bg-card', separated && 'border-b', className)}>
      <div
        className={cn(
          'flex items-center justify-between gap-4 px-4 md:px-6',
          density === 'compact' ? 'min-h-14 py-2' : 'min-h-[76px] py-3',
        )}
      >
        <div
          className={cn(
            'min-w-0',
            density === 'compact' && 'flex items-baseline gap-3 overflow-hidden',
          )}
        >
          <h1
            className={cn(
              'shrink-0 font-bold tracking-[-0.02em]',
              density === 'compact' ? 'text-lg' : 'text-xl',
            )}
          >
            {title}
          </h1>
          {description ? (
            <p
              className={cn(
                'truncate text-sm text-muted-foreground',
                density === 'default' && 'mt-1 sm:whitespace-normal',
                density === 'compact' && 'hidden sm:block',
              )}
            >
              {description}
            </p>
          ) : null}
        </div>
        {taskCenter ? <div className="shrink-0">{taskCenter}</div> : null}
      </div>
    </header>
  )
}
