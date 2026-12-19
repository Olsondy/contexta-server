import { z } from 'zod'

const pointSchema = z.strictObject({ x: z.number().finite(), y: z.number().finite() })
const poseSchema = pointSchema.extend({ r: z.number().finite() })
const sideSchema = z.enum(['left', 'right'])
const arcSchema = poseSchema.extend({
  radii: z.tuple([z.number().positive(), z.number().positive()]),
})
const commonLayer = z.strictObject({
  file: z.string().regex(/^[a-z0-9-]+\.svg$/),
  z: z.number().int().nonnegative(),
  pivot: pointSchema,
  bytes: z.number().int().positive(),
})
const rangeSchema = z.tuple([z.number().finite(), z.number().finite()])
const pairSchema = z.tuple([z.number().finite(), z.number().finite()])

export const buddySourceLayerSchema = z.discriminatedUnion('role', [
  commonLayer.extend({ role: z.literal('body') }),
  commonLayer.extend({ role: z.literal('eye'), side: sideSchema, look: pointSchema.optional() }),
  commonLayer.extend({
    role: z.literal('ear'),
    side: sideSchema,
    range: rangeSchema,
    hinge: z.strictObject({ from: pairSchema, to: pairSchema, normal: pairSchema }),
  }),
  commonLayer.extend({ role: z.literal('hand'), side: sideSchema, range: rangeSchema }),
  commonLayer.extend({ role: z.literal('eyewear'), slide: pointSchema }),
  commonLayer.extend({
    role: z.literal('silhouette'),
    variant: z.enum(['shadow', 'rim']),
    part: z.enum(['figure', 'hand']),
    side: sideSchema.optional(),
  }),
])

export const buddySourceBundleSchema = z.strictObject({
  rigVersion: z.literal(2),
  buddyId: z.string().regex(/^[a-z0-9-]+$/),
  form: z.string().regex(/^[a-z0-9-]+$/),
  version: z.string().regex(/^[0-9a-f]{12}$/),
  canvas: z.literal(1254),
  background: z.literal('#ece4d7'),
  cropSide: z.literal('none'),
  naturalCorner: z.enum(['bottom-left', 'bottom-right']),
  entrance: z.strictObject({
    type: z.literal('wall-peek'),
    tilt: z.literal(1.25),
    cut: z.literal(340),
    poses: z.strictObject({
      hidden: poseSchema,
      crown: poseSchema,
      bob: poseSchema,
      split: poseSchema,
      overshoot: poseSchema,
      settle: poseSchema,
      rest: poseSchema,
      out: poseSchema,
    }),
    grip: z.strictObject({
      side: sideSchema,
      x: z.number().finite(),
      outX: z.number().finite(),
      y2: z.number().finite(),
      y3: z.number().finite(),
      r: z.number().finite(),
    }),
    wave: poseSchema.extend({ side: sideSchema }),
    arcs: z.strictObject({ head: arcSchema, hand: arcSchema }),
  }),
  layers: z.array(buddySourceLayerSchema).min(1),
})
