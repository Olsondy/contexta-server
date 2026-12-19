import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { cliBridgeGenerateResponseSchema } from '@/modules/content/generation/cli-bridge-client'

type Schema = {
  $ref?: string
  type?: string | string[]
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: boolean
  unevaluatedProperties?: boolean
  enum?: unknown[]
  const?: unknown
  anyOf?: Schema[]
  minimum?: number
  maximum?: number
  minLength?: number
  pattern?: string
}

const contract: {
  $defs: Record<string, Schema>
  'x-endpoints': { generate: { responses: Record<string, string> } }
} = JSON.parse(
  readFileSync(new URL('../services/cli-bridge/contract.json', import.meta.url), 'utf8'),
)

function dereference(schema: Schema): Schema {
  const { $ref, ...local } = schema
  if (!$ref) return local
  const inherited = dereference(contract.$defs[$ref.replace('#/$defs/', '')] as Schema)
  return {
    ...inherited,
    ...local,
    ...(inherited.properties || local.properties
      ? { properties: { ...inherited.properties, ...local.properties } }
      : {}),
    ...(inherited.required || local.required
      ? { required: [...(inherited.required ?? []), ...(local.required ?? [])] }
      : {}),
  }
}

function normalize(schema: Schema): Schema {
  const { properties, type, anyOf, unevaluatedProperties, ...rest } = dereference(schema)
  if (anyOf) {
    const nullOption = anyOf.findIndex((item) => item.type === 'null')
    const nonNull = anyOf.find((_, index) => index !== nullOption)
    if (anyOf.length !== 2 || nullOption < 0 || !nonNull) throw new Error('Unexpected Zod union')
    const item = normalize(nonNull)
    if ('enum' in item) return { enum: [null, ...(item.enum ?? [])].sort() }
    return { ...item, type: ['null', String(item.type)].sort() }
  }
  if ('const' in rest) return { enum: [rest.const] }
  if (rest.enum) return { enum: [...rest.enum].sort() }
  return {
    ...rest,
    ...(rest.required ? { required: [...rest.required].sort() } : {}),
    ...(type ? { type: Array.isArray(type) ? [...type].sort() : type } : {}),
    ...(properties
      ? {
          properties: Object.fromEntries(
            Object.entries(properties).map(([key, value]) => [key, normalize(value)]),
          ),
        }
      : {}),
    ...(unevaluatedProperties === false ? { additionalProperties: false } : {}),
  }
}

it('keeps the Worker success response validator aligned with the Bridge JSON Schema', () => {
  const { $schema: _dialect, ...worker }: Schema & { $schema?: string } = JSON.parse(
    JSON.stringify(z.toJSONSchema(cliBridgeGenerateResponseSchema)),
  )
  const reference = contract['x-endpoints'].generate.responses['200']
  expect(normalize(worker)).toEqual(normalize({ $ref: reference }))
})
