import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { serializeClientApiFixtureDocument } from '@/modules/client-api/fixtures'
import { serializeClientOpenApiDocument } from '@/modules/client-api/openapi'

const artifacts = [
  { path: 'docs/api/openapi.v1.json', content: serializeClientOpenApiDocument() },
  { path: 'docs/api/fixtures.v1.json', content: serializeClientApiFixtureDocument() },
]
const checking = process.argv.includes('--check')

if (checking) {
  for (const artifact of artifacts) {
    const current = await readFile(path.resolve(process.cwd(), artifact.path), 'utf8').catch(
      () => null,
    )
    if (current !== artifact.content) {
      console.error(`${artifact.path} is out of date; run pnpm api:generate`)
      process.exitCode = 1
    }
  }
} else {
  for (const artifact of artifacts) {
    await writeFile(path.resolve(process.cwd(), artifact.path), artifact.content, 'utf8')
    console.info(`Generated ${artifact.path}`)
  }
}
