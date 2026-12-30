'use client'

import { useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import { SheetBody } from '@/components/sheet-layout'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'

export function ImportPreviewSheet({
  title,
  closeHref,
  comparing,
  children,
}: {
  title: string
  closeHref: string
  comparing: boolean
  children: ReactNode
}) {
  const router = useRouter()
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) router.replace(closeHref, { scroll: false })
      }}
    >
      <SheetContent className={comparing ? 'w-full max-w-5xl' : 'w-full max-w-xl'}>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <SheetBody className="space-y-5">{children}</SheetBody>
      </SheetContent>
    </Sheet>
  )
}
