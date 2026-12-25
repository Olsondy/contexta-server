'use client'

import { useEffect, useRef } from 'react'

import { cn } from '@/lib/utils'

/** Lets the pointer cross the gap between two items without the highlight fading out. */
const HOLD_MS = 100

/** Layout offsets ignore transforms, so popup zoom and card lift do not skew the measurement. */
function layoutBox(item: HTMLElement, container: HTMLElement) {
  let left = 0
  let top = 0
  let node: HTMLElement | null = item
  while (node && node !== container) {
    const parent = node.offsetParent as HTMLElement | null
    left += node.offsetLeft
    top += node.offsetTop
    if (parent && parent !== container) {
      left += parent.clientLeft
      top += parent.clientTop
    }
    node = parent
  }
  return { left, top, width: item.offsetWidth, height: item.offsetHeight }
}

/**
 * Hover background that slides between the items of its parent element. The parent must be
 * `relative isolate`; items must leave their own hover background transparent.
 *
 * `hover` follows the pointer over descendants matching `items`, skipping those that belong to a
 * nested highlight; `highlighted` follows the Base UI `data-highlighted` item, covering keyboard
 * navigation in menus and lists.
 */
function SlidingHighlight({
  track = 'hover',
  items = '[data-highlight-item]',
  className,
}: {
  track?: 'hover' | 'highlighted'
  items?: string
  className?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const indicator = ref.current
    const container = indicator?.parentElement
    if (!indicator || !container) return

    let current: HTMLElement | null = null
    let geometry = ''
    let hideTimer: ReturnType<typeof setTimeout> | undefined

    const place = (slide: boolean) => {
      if (!current) {
        // Drop the old box so a hidden highlight cannot extend a shrunken scroll area.
        geometry = ''
        indicator.style.translate = ''
        indicator.style.width = ''
        indicator.style.height = ''
        return
      }
      const { left, top, width, height } = layoutBox(current, container)
      const next = `${left},${top},${width},${height}`
      if (next === geometry) return
      geometry = next
      indicator.toggleAttribute('data-instant', !slide)
      indicator.style.translate = `${left}px ${top}px`
      indicator.style.width = `${width}px`
      indicator.style.height = `${height}px`
    }

    const resizeObserver = new ResizeObserver(() => refresh())

    const hide = () => {
      clearTimeout(hideTimer)
      if (current) resizeObserver.unobserve(current)
      current = null
      indicator.removeAttribute('data-visible')
    }

    const activate = (item: HTMLElement | null) => {
      clearTimeout(hideTimer)
      if (!item) {
        if (current) hideTimer = setTimeout(hide, HOLD_MS)
        return
      }
      if (item === current) return
      const slide = current !== null
      if (current) resizeObserver.unobserve(current)
      current = item
      resizeObserver.observe(item)
      indicator.dataset.variant = item.dataset.variant ?? 'default'
      place(slide)
      indicator.setAttribute('data-visible', '')
    }

    // Layout changes move the highlight with its item instead of animating it.
    const refresh = () => {
      if (current && !container.contains(current)) hide()
      place(false)
    }

    const syncHighlighted = () =>
      activate(container.querySelector<HTMLElement>('[data-highlighted]'))

    const mutationObserver = new MutationObserver((records) => {
      if (track === 'highlighted') syncHighlighted()
      if (records.some((record) => record.type === 'childList')) refresh()
    })

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || !(event.target instanceof Element)) return
      const item = event.target.closest<HTMLElement>(items)
      const owner = item?.parentElement?.closest(':has(> [data-slot=sliding-highlight])')
      activate(item && owner === container ? item : null)
    }
    const onPointerLeave = () => activate(null)

    resizeObserver.observe(container)
    mutationObserver.observe(container, {
      childList: true,
      subtree: true,
      attributes: track === 'highlighted',
      attributeFilter: track === 'highlighted' ? ['data-highlighted'] : undefined,
    })
    if (track === 'highlighted') {
      syncHighlighted()
    } else {
      container.addEventListener('pointerover', onPointerOver)
      container.addEventListener('pointerleave', onPointerLeave)
    }

    return () => {
      hide()
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      container.removeEventListener('pointerover', onPointerOver)
      container.removeEventListener('pointerleave', onPointerLeave)
    }
  }, [track, items])

  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-slot="sliding-highlight"
      className={cn(
        'pointer-events-none absolute top-0 left-0 -z-10 m-0 rounded-md border-0 bg-accent-muted opacity-0 transition-[translate,width,height,opacity,background-color] duration-(--duration-normal) ease-(--ease-out) data-visible:opacity-100 data-[variant=destructive]:bg-destructive/10 dark:data-[variant=destructive]:bg-destructive/20 motion-safe:data-instant:transition-opacity motion-reduce:transition-none',
        className,
      )}
    />
  )
}

export { SlidingHighlight }
