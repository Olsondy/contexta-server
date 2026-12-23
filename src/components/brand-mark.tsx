import Image from 'next/image'
import { cn } from '@/lib/utils'

/** 透明底的落笔成线标志，明暗主题各用一份配色，由根节点的 dark class 切换。 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn('edition-loom-mark block size-8 shrink-0', className)}>
      <Image
        src="/brand/edition-loom-quill-thread-light.svg"
        alt=""
        width={32}
        height={32}
        loading="eager"
        className="size-full dark:hidden"
      />
      <Image
        src="/brand/edition-loom-quill-thread-dark.svg"
        alt=""
        width={32}
        height={32}
        loading="eager"
        className="hidden size-full dark:block"
      />
    </span>
  )
}
