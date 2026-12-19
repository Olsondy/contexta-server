import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { generateClientOpenApiDocument } from '@/modules/client-api/openapi'
import { findBreakingOpenApiChanges } from '@/modules/client-api/openapi-compatibility'

const baselineArgument = process.argv[2]
if (!baselineArgument) {
  console.error('Usage: pnpm api:compat <baseline-openapi.json>')
  process.exitCode = 2
} else {
  const baseline = JSON.parse(await readFile(path.resolve(process.cwd(), baselineArgument), 'utf8'))
  const changes = findBreakingOpenApiChanges(baseline, generateClientOpenApiDocument())
  if (changes.length > 0) {
    console.error(changes.join('\n'))
    process.exitCode = 1
  } else {
    console.info('No breaking Client API changes detected')
  }
}
