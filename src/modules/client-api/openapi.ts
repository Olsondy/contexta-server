import { z } from 'zod'
import { clientApiContractRegistry } from '@/modules/client-api/contract-registry'
import {
  apiErrorSchema,
  clientApiVersion,
  clientContentSchemaVersion,
} from '@/modules/client-api/contracts/common'
import type { ClientApiErrorDefinition } from '@/modules/client-api/error-catalog'

type JsonObject = Record<string, unknown>

function withoutDialect(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutDialect)
  if (!schema || typeof schema !== 'object') return schema
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) =>
      key === '$schema' ? [] : [[key, withoutDialect(value)]],
    ),
  )
}

export function zodToOpenApiSchema(schema: z.ZodType): JsonObject {
  return withoutDialect(
    z.toJSONSchema(schema, { target: 'draft-2020-12', unrepresentable: 'any' }),
  ) as JsonObject
}

function parametersFor(location: 'path' | 'query', schema: z.ZodObject | undefined): JsonObject[] {
  if (!schema) return []
  const jsonSchema = zodToOpenApiSchema(schema)
  const properties = (jsonSchema.properties ?? {}) as Record<string, JsonObject>
  const required = new Set(
    Array.isArray(jsonSchema.required)
      ? jsonSchema.required.filter((name): name is string => typeof name === 'string')
      : [],
  )
  return Object.keys(properties)
    .sort()
    .map((name) => ({
      name,
      in: location,
      required: location === 'path' || required.has(name),
      schema: properties[name],
    }))
}

function securityFor(authentication: string): JsonObject[] {
  switch (authentication) {
    case 'optionalBearer':
      return [{}, { bearerAuth: [] }]
    case 'requiredBearer':
      return [{ bearerAuth: [] }]
    case 'h5RefreshCookie':
      return [{ refreshCookie: [] }]
    case 'closureAction':
      return [{ closureActionAuth: [] }]
    case 'bearerOrRefreshCookie':
      return [{ bearerAuth: [] }, { refreshCookie: [] }]
    default:
      return []
  }
}

function errorResponses(errors: readonly ClientApiErrorDefinition[]) {
  const byStatus = new Map<number, ClientApiErrorDefinition[]>()
  for (const error of errors) {
    const current = byStatus.get(error.status) ?? []
    if (!current.some((item) => item.code === error.code)) current.push(error)
    byStatus.set(error.status, current)
  }
  return Object.fromEntries(
    [...byStatus.entries()]
      .sort(([left], [right]) => left - right)
      .map(([status, definitions]) => [
        String(status),
        {
          description: definitions.map((error) => `${error.code}: ${error.message}`).join('; '),
          content: {
            'application/json': {
              schema: zodToOpenApiSchema(apiErrorSchema),
              examples: Object.fromEntries(
                definitions.map((error) => [
                  error.code,
                  {
                    value: {
                      code: error.code,
                      message: error.message,
                      requestId: 'req_example',
                    },
                  },
                ]),
              ),
            },
          },
          'x-error-codes': definitions.map((error) => error.code),
        },
      ]),
  )
}

function successResponse(
  success: (typeof clientApiContractRegistry)[number]['success'],
): JsonObject {
  if (success.kind === 'redirect') {
    return {
      description: success.description,
      headers: {
        Location: {
          required: true,
          description: success.locationDescription,
          schema: { type: 'string', format: 'uri' },
        },
        'X-Request-Id': { required: true, schema: { type: 'string' } },
        'Cache-Control': { required: true, schema: { type: 'string', const: 'no-store' } },
        'Referrer-Policy': { required: true, schema: { type: 'string', const: 'no-referrer' } },
      },
    }
  }
  if (success.kind === 'binary') {
    return {
      description: success.description,
      content: { [success.mediaType]: { schema: { type: 'string', format: 'binary' } } },
      headers: {
        'Cache-Control': {
          required: true,
          schema: { type: 'string', const: success.cacheControl },
        },
      },
    }
  }
  return {
    description: success.description,
    content: { 'application/json': { schema: zodToOpenApiSchema(success.schema) } },
    ...(success.setRefreshCookie
      ? {
          headers: {
            'Set-Cookie': {
              description:
                'H5 refresh cookie；API host-only、HttpOnly、SameSite=Lax，production 必须 Secure',
              schema: { type: 'string' },
            },
          },
        }
      : {}),
  }
}

export function generateClientOpenApiDocument(): JsonObject {
  const paths: Record<string, JsonObject> = {}
  for (const endpoint of clientApiContractRegistry) {
    const parameters = [
      ...parametersFor('path', endpoint.request?.path),
      ...parametersFor('query', endpoint.request?.query),
      ...(endpoint.idempotency === 'required'
        ? [
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: true,
              schema: { type: 'string', minLength: 8, maxLength: 160 },
            },
          ]
        : []),
    ]
    const operation: JsonObject = {
      operationId: endpoint.operationId,
      summary: endpoint.summary,
      ...(endpoint.description ? { description: endpoint.description } : {}),
      tags: endpoint.tags,
      security: securityFor(endpoint.authentication),
      'x-authentication-mode': endpoint.authentication,
      'x-idempotency': endpoint.idempotency,
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(endpoint.request?.multipart
        ? {
            requestBody: {
              required: true,
              description: endpoint.request.multipart.description,
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    required: [endpoint.request.multipart.fieldName],
                    properties: {
                      [endpoint.request.multipart.fieldName]: {
                        type: 'string',
                        format: 'binary',
                        maxLength: endpoint.request.multipart.maxBytes,
                      },
                    },
                  },
                  encoding: {
                    [endpoint.request.multipart.fieldName]: {
                      contentType: endpoint.request.multipart.mediaTypes.join(', '),
                    },
                  },
                },
              },
            },
          }
        : {}),
      ...(endpoint.request?.body
        ? {
            requestBody: {
              required: true,
              content: {
                'application/json': { schema: zodToOpenApiSchema(endpoint.request.body) },
              },
            },
          }
        : {}),
      responses:
        endpoint.success.kind === 'redirect'
          ? {
              [String(endpoint.success.status)]: {
                ...successResponse(endpoint.success),
                description: `${endpoint.success.description}；失败时同样重定向并只携带稳定 error code`,
                'x-error-codes': endpoint.errors.map((error) => error.code),
              },
            }
          : {
              [String(endpoint.success.status)]: successResponse(endpoint.success),
              ...(endpoint.success.kind === 'json' && endpoint.success.existing
                ? {
                    [String(endpoint.success.existing.status)]: {
                      ...successResponse(endpoint.success),
                      description: endpoint.success.existing.description,
                    },
                  }
                : {}),
              ...(endpoint.success.kind === 'json' && endpoint.success.notModified
                ? {
                    '304': {
                      description: 'If-None-Match 命中当前 ETag；响应无 body',
                      headers: {
                        ETag: { required: true, schema: { type: 'string' } },
                        'X-Request-Id': { required: true, schema: { type: 'string' } },
                      },
                    },
                  }
                : {}),
              ...errorResponses(endpoint.errors),
            },
    }
    paths[endpoint.path] = { ...(paths[endpoint.path] ?? {}), [endpoint.method]: operation }
  }

  const tags = [...new Set(clientApiContractRegistry.flatMap((endpoint) => endpoint.tags))]
    .sort()
    .map((name) => ({ name }))

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: 'Contexta Client API',
      version: clientApiVersion,
      description:
        'Contexta 小程序与 H5 共用的正式 REST API。/api/v1/status 是诊断路由，不属于本契约。',
    },
    tags,
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'opaque' },
        closureActionAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'closure-action' },
        refreshCookie: { type: 'apiKey', in: 'cookie', name: 'contexta_refresh' },
      },
    },
    'x-client-schema-version': clientContentSchemaVersion,
  }
}

function sortObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortObjectKeys)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, sortObjectKeys(item)]),
  )
}

export function serializeClientOpenApiDocument(document = generateClientOpenApiDocument()): string {
  return `${JSON.stringify(sortObjectKeys(document), null, 2)}\n`
}
