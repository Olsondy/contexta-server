import { Check, Copy } from 'lucide-react'
import { cn } from '@/lib/utils'

const iconClassName =
  'col-start-1 row-start-1 size-3 transition-[opacity,scale] duration-(--duration-normal) ease-(--ease-out) motion-reduce:transition-opacity'
const hiddenClassName = 'scale-40 opacity-0'

/** Crossfades the copy icon into a check while the copied state lasts. */
export function CopyStatusIcon({ copied }: { copied: boolean }) {
  return (
    <span data-slot="copy-status-icon" aria-hidden="true" className="grid place-items-center">
      <Copy className={cn(iconClassName, copied && hiddenClassName)} />
      <Check className={cn(iconClassName, 'text-success', !copied && hiddenClassName)} />
    </span>
  )
}
