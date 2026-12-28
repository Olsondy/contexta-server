'use client'

import { type ComponentProps, type ComponentType, useEffect, useState } from 'react'
import { TableCell, TableRow } from '@/components/ui/table'
import { cn } from '@/lib/utils'

/** Slightly longer than --duration-reveal-exit, so content unmounts only after it has folded. */
const EXIT_MS = 240

/** Keeps content mounted until its fold has finished. */
function useReveal(open: boolean) {
  const [mounted, setMounted] = useState(open)
  // Content that is open from the start belongs to the page entrance and does not unfold.
  const [unfolds, setUnfolds] = useState(false)
  if (open && !mounted) {
    setMounted(true)
    setUnfolds(true)
  }
  useEffect(() => {
    if (open) return
    const timer = setTimeout(() => setMounted(false), EXIT_MS)
    return () => clearTimeout(timer)
  }, [open])
  return { mounted: mounted || open, unfolds }
}

function RevealPanel({
  open,
  unfolds,
  className,
  children,
  ...props
}: ComponentProps<'div'> & { open: boolean; unfolds: boolean }) {
  return (
    <div
      data-slot="reveal"
      inert={!open}
      className={cn(
        'grid grid-cols-1 transition-[grid-template-rows,opacity] ease-(--ease-out)',
        open
          ? 'grid-rows-[1fr] duration-(--duration-reveal)'
          : 'grid-rows-[0fr] opacity-0 duration-(--duration-reveal-exit)',
        unfolds && 'starting:grid-rows-[0fr] starting:opacity-0',
      )}
      {...props}
    >
      <div className="min-h-0 min-w-0 overflow-y-clip">
        <div className={className}>{children}</div>
      </div>
    </div>
  )
}

/** Content that folds open and closed below its own toggle. */
export function Reveal({ open, ...props }: ComponentProps<'div'> & { open: boolean }) {
  const { mounted, unfolds } = useReveal(open)
  return mounted ? <RevealPanel open={open} unfolds={unfolds} {...props} /> : null
}

/** A detail row spanning a table; it folds inside its cell, so the rows below move with it. */
export function RevealTableRow({
  open,
  colSpan,
  className,
  children,
  row: Row = TableRow,
  ...props
}: Omit<ComponentProps<typeof TableRow>, 'ref'> & {
  open: boolean
  colSpan: number
  /** A row component with its own layout motion. */
  row?: ComponentType<Omit<ComponentProps<typeof TableRow>, 'ref'>>
}) {
  const { mounted, unfolds } = useReveal(open)
  if (!mounted) return null
  return (
    <Row {...props}>
      <TableCell colSpan={colSpan} className="p-0 whitespace-normal">
        <RevealPanel open={open} unfolds={unfolds} className={className}>
          {children}
        </RevealPanel>
      </TableCell>
    </Row>
  )
}
