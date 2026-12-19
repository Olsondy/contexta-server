import { cn } from '@/lib/utils'

const WORKFLOW_PATH =
  'M 160,260 C 260,260 280,390 380,390 C 460,390 520,320 620,320 C 760,320 780,690 940,690 C 1080,690 1100,410 1180,410 C 1240,410 1280,470 1360,470'

const WORKFLOW_NODES = [
  { cx: 160, cy: 260, radius: 5, textX: 175, textY: 264, label: '01. Content Input' },
  {
    cx: 380,
    cy: 390,
    radius: 5,
    textX: 380,
    textY: 370,
    textAnchor: 'middle',
    label: '02. Draft Generation',
  },
  {
    cx: 620,
    cy: 320,
    radius: 5,
    textX: 620,
    textY: 300,
    textAnchor: 'middle',
    label: '03. Review & Refine',
  },
  {
    cx: 940,
    cy: 690,
    radius: 4.5,
    textX: 940,
    textY: 712,
    textAnchor: 'middle',
    label: '04. Approval',
  },
  { cx: 1180, cy: 410, radius: 5.5, textX: 1195, textY: 414, label: '05. Publish' },
  {
    cx: 1360,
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
          d={WORKFLOW_PATH}
          vectorEffect="non-scaling-stroke"
        />

        {WORKFLOW_NODES.map(({ cx, cy, radius, textX, textY, label, ...node }) => (
          <g key={`${cx}-${cy}`}>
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
