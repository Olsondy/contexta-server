import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'

const WORKFLOW_PATH =
  'M 160,260 C 260,260 280,390 380,390 C 460,390 520,320 620,320 C 760,320 780,690 940,690 C 1080,690 1100,410 1180,410 C 1240,410 1280,470 1360,470'

/** Matches the flow and node animations in globals.css. */
const FLOW_SECONDS = 12
/** Half the pulse's length as a share of the path, so a node peaks with the pulse centred on it. */
const HALF_PULSE = 30 / 1600
/** Where the node animation peaks within its cycle. */
const NODE_PEAK = 0.03

/** Negative, so every node is already in step with the pulse on first paint. */
function nodeDelay(at: number) {
  return `${((at - HALF_PULSE - NODE_PEAK - 1) * FLOW_SECONDS).toFixed(2)}s`
}

/** `at` is the node's position along the path by length, from 0 to 1. */
const WORKFLOW_NODES = [
  { cx: 160, at: 0, cy: 260, radius: 5, textX: 175, textY: 264, label: '01. Content Input' },
  {
    cx: 380,
    at: 0.1639,
    cy: 390,
    radius: 5,
    textX: 380,
    textY: 370,
    textAnchor: 'middle',
    label: '02. Draft Generation',
  },
  {
    cx: 620,
    at: 0.3203,
    cy: 320,
    radius: 5,
    textX: 620,
    textY: 300,
    textAnchor: 'middle',
    label: '03. Review & Refine',
  },
  {
    cx: 940,
    at: 0.6398,
    cy: 690,
    radius: 4.5,
    textX: 940,
    textY: 712,
    textAnchor: 'middle',
    label: '04. Approval',
  },
  { cx: 1180, at: 0.8809, cy: 410, radius: 5.5, textX: 1195, textY: 414, label: '05. Publish' },
  {
    cx: 1360,
    at: 1,
    cy: 470,
    radius: 4.5,
    textX: 1345,
    textY: 494,
    textAnchor: 'end',
    label: '06. Delivery',
  },
] as const

export function LoomAmbientBackdrop({ className }: { className?: string }) {
  return (
    <div
      data-slot="loom-ambient-backdrop"
      aria-hidden="true"
      className={cn('pointer-events-none fixed inset-0 z-0 overflow-hidden', className)}
    >
      <div data-slot="loom-ambient-glow" />
      <div data-slot="loom-dot-matrix" />

      <svg
        data-slot="loom-workflow-canvas"
        aria-hidden="true"
        focusable="false"
        className="pointer-events-none absolute inset-0 size-full select-none"
        viewBox="0 0 1440 900"
        preserveAspectRatio="none"
      >
        <path data-slot="loom-workflow-route" d={WORKFLOW_PATH} vectorEffect="non-scaling-stroke" />
        <path
          data-slot="loom-workflow-pulse"
          pathLength="1600"
          // Scales with the canvas: a screen-space dash would drift away from the nodes.
          d={WORKFLOW_PATH}
        />

        {WORKFLOW_NODES.map(({ cx, cy, at, radius, textX, textY, label, ...node }) => (
          <g key={`${cx}-${cy}`} style={{ '--node-delay': nodeDelay(at) } as CSSProperties}>
            <circle data-slot="loom-workflow-halo" cx={cx} cy={cy} r={radius * 3.2} />
            <circle
              data-slot="loom-workflow-node"
              cx={cx}
              cy={cy}
              r={radius}
              vectorEffect="non-scaling-stroke"
            />
            <text
              data-slot="loom-workflow-label"
              x={textX}
              y={textY}
              textAnchor={'textAnchor' in node ? node.textAnchor : undefined}
            >
              {label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  )
}
