'use client'

import { ImageOff } from 'lucide-react'
import Image from 'next/image'
import { useState } from 'react'
import { cn } from '@/lib/utils'
import type { WordbookCoverDto } from '@/modules/content/wordbook-cover-presets'

const variants = {
  thumbnail: { key: 'thumbnailUrl', width: 210, height: 300 },
  card: { key: 'cardUrl', width: 420, height: 600 },
} as const

export function WordbookCoverImage({
  cover,
  size = 'thumbnail',
  loading,
  className,
}: {
  cover: WordbookCoverDto
  size?: keyof typeof variants
  loading?: 'eager' | 'lazy'
  className?: string
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const variant = variants[size]
  const src = cover[variant.key]
  return (
    <span
      className={cn(
        'relative block aspect-7/10 w-14 shrink-0 overflow-hidden rounded-md bg-muted',
        className,
      )}
    >
      {failedUrl === src ? (
        <span
          className="absolute inset-0 flex items-center justify-center text-muted-foreground"
          role="img"
          aria-label="封面加载失败"
        >
          <ImageOff className="size-5" aria-hidden="true" />
        </span>
      ) : (
        <Image
          src={src}
          alt=""
          width={variant.width}
          height={variant.height}
          loading={loading}
          unoptimized
          className="h-full w-full object-cover"
          onError={() => setFailedUrl(src)}
        />
      )}
    </span>
  )
}
