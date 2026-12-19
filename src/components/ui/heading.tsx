import type { ReactNode } from 'react'
import { InfoButton } from '@/components/ui/info-button'
import type { InfobarContent } from '@/components/ui/infobar'

interface HeadingProps {
  as?: 'h1' | 'h2'
  title: ReactNode
  description?: string
  infoContent?: InfobarContent
}

export function Heading({ as: Tag = 'h2', title, description, infoContent }: HeadingProps) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <Tag className="text-2xl font-semibold tracking-tight md:text-3xl md:font-bold">
          {title}
        </Tag>
        {infoContent && (
          <div className="pt-1">
            <InfoButton content={infoContent} />
          </div>
        )}
      </div>
      {description ? (
        <p className="text-muted-foreground text-base leading-relaxed">{description}</p>
      ) : null}
    </div>
  )
}
