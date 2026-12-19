import Image from 'next/image'
import { cn } from '@/lib/utils'

/** 保留内容收纳盒的完整画面与浅紫背景，明暗主题共用原色资产。 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn('edition-loom-mark block size-8 shrink-0', className)}>
      <Image
        src="/brand/edition-loom-content-vessel-c2.png"
        alt=""
        width={32}
        height={32}
        sizes="32px"
        loading="eager"
        className="size-full rounded-lg object-contain"
      />
    </span>
  )
}
