import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { publicAssetsOrigin } from '@/config/public-assets'

// Repository rules that Biome and TypeScript cannot express. Each failure says how to fix it.

const root = path.resolve(import.meta.dirname, '..')
const srcRoot = path.join(root, 'src')

function listFiles(directory: string, extensions: readonly string[]): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(entryPath, extensions))
    else if (extensions.some((extension) => entry.name.endsWith(extension))) files.push(entryPath)
  }
  return files
}

const relative = (file: string) => path.relative(root, file)
const read = (file: string) => readFileSync(file, 'utf8')
const sourceFiles = listFiles(srcRoot, ['.ts', '.tsx'])

function findLines(files: readonly string[], pattern: RegExp): string[] {
  return files.flatMap((file) =>
    read(file)
      .split('\n')
      .flatMap((line, index) => (pattern.test(line) ? [`${relative(file)}:${index + 1}`] : [])),
  )
}

const IMPORT_FROM =
  /^\s*(?:import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/gm

/** Runtime module specifiers of a file; `import type` and all-`type` named imports are skipped. */
function runtimeImports(source: string): string[] {
  const specifiers: string[] = []
  for (const match of source.matchAll(IMPORT_FROM)) {
    const [, typeOnly, clause = '', fromSpecifier, sideEffect, dynamic] = match
    if (fromSpecifier) {
      const named = clause.match(/\{([^}]*)\}/)
      const onlyNamed =
        clause
          .replace(/\{[^}]*\}/, '')
          .replace(/,/g, '')
          .trim() === ''
      const names =
        named?.[1]
          ?.split(',')
          .map((name) => name.trim())
          .filter(Boolean) ?? []
      const allTypes =
        onlyNamed && names.length > 0 && names.every((name) => name.startsWith('type '))
      if (!typeOnly && !allTypes) specifiers.push(fromSpecifier)
    } else if (sideEffect ?? dynamic) specifiers.push((sideEffect ?? dynamic) as string)
  }
  return specifiers
}

function resolveLocal(fromFile: string, specifier: string): string | undefined {
  let base: string
  if (specifier.startsWith('@/')) base = path.join(srcRoot, specifier.slice(2))
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(fromFile), specifier)
  else return undefined
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
}

const hasDirective = (file: string, directive: string) =>
  new RegExp(`^\\s*['"]${directive}['"]`).test(read(file))

// Server-only modules and SDKs a Client Component must never pull into the browser bundle.
const SERVER_ONLY_IMPORTS = [
  /^@\/db(\/|$)/,
  /^@\/config\/(env|worker-env)$/,
  /^@\/lib\/logger$/,
  /^server-only$/,
  /^node:/,
  /^(postgres|drizzle-orm|pino)(\/|$)/,
  /^@ai-sdk\/(anthropic|openai)$/,
  /^@aws-sdk\//,
  /^tencentcloud-sdk/,
]

describe('source guardrails', () => {
  it('keeps server modules, secrets and SDKs out of Client Components', () => {
    const violations = new Set<string>()
    for (const clientFile of sourceFiles.filter((file) => hasDirective(file, 'use client'))) {
      const seen = new Set([clientFile])
      const queue: string[][] = [[clientFile]]
      while (queue.length > 0) {
        const chain = queue.shift() as string[]
        const current = chain.at(-1) as string
        for (const specifier of runtimeImports(read(current))) {
          const resolved = resolveLocal(current, specifier)
          const alias = resolved
            ? `@/${path.relative(srcRoot, resolved).replace(/(\/index)?\.tsx?$/, '')}`
            : specifier
          if (SERVER_ONLY_IMPORTS.some((pattern) => pattern.test(alias))) {
            violations.add(`${chain.map(relative).join(' -> ')} -> ${alias}`)
            continue
          }
          // A Server Action module is a network boundary: its imports stay on the server.
          if (!resolved || seen.has(resolved) || hasDirective(resolved, 'use server')) continue
          seen.add(resolved)
          queue.push([...chain, resolved])
        }
      }
    }
    expect(
      [...violations],
      'Client Components must not import the database, server env, logger, node: built-ins or provider SDKs, even indirectly. Move the work into a Server Component or a `use server` action and pass plain data down.',
    ).toEqual([])
  })

  it('keeps the admin UI off the Client API', () => {
    const adminFiles = [
      ...listFiles(path.join(srcRoot, 'app/dashboard'), ['.ts', '.tsx']),
      ...listFiles(path.join(srcRoot, 'app/login'), ['.ts', '.tsx']),
      ...listFiles(path.join(srcRoot, 'components'), ['.ts', '.tsx']),
    ]
    expect(
      findLines(adminFiles, /['"`]\/api\/v1\b/),
      'The admin UI calls module services from Server Components or Server Actions, never this repository’s `/api/v1` over HTTP.',
    ).toEqual([])
  })

  it('never exposes an anonymous learner flow', () => {
    expect(
      findLines(sourceFiles, /auth\/anonymous/),
      'Learners sign in with a real account; do not add `/auth/anonymous` or any anonymous account flow.',
    ).toEqual([])
    expect(existsSync(path.join(srcRoot, 'app/api/v1/auth/anonymous'))).toBe(false)
  })

  it('keeps production hosts in configuration', () => {
    const outsideConfig = sourceFiles.filter(
      (file) => !file.startsWith(path.join(srcRoot, 'config')),
    )
    expect(
      findLines(outsideConfig, /mycontexta\.com/),
      'Read production origins from `src/config` or the environment instead of hardcoding `mycontexta.com`.',
    ).toEqual([])
  })

  it('does not bring back retired brand names', () => {
    const userFacing = [
      ...sourceFiles,
      ...listFiles(srcRoot, ['.css', '.json']),
      ...listFiles(path.join(root, 'public'), ['.json', '.txt', '.webmanifest']),
    ]
    expect(
      findLines(userFacing, /koala|toelix|托立思/i),
      'The product is Edition Loom (Content Operations Studio) on `contexta-*` identifiers; Koala, Toelix and 托立思 only survive in historical ADRs.',
    ).toEqual([])
  })

  it('draws icons with lucide-react rather than emoji', () => {
    expect(
      findLines(sourceFiles, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u),
      'Use a named `lucide-react` icon instead of an emoji or Unicode symbol.',
    ).toEqual([])
    expect(
      findLines(sourceFiles, /import\s+\*\s+as\s+\w+\s+from\s+['"]lucide-react['"]/),
      'Import lucide icons by name (`import { Check } from "lucide-react"`) so unused icons are tree-shaken.',
    ).toEqual([])
  })

  it('picks dates through the shared Calendar pickers', () => {
    expect(
      findLines(sourceFiles, /type=["'{]+(date|datetime-local)["'}]/),
      'Use `DatePicker` or `DateTimePicker` from `@/components/ui` (pass `name` inside forms) instead of a native date input.',
    ).toEqual([])
  })

  it('uses canonical Tailwind 4 class names', () => {
    const legacy: Record<string, string> = {
      'break-words': 'wrap-break-word',
      'flex-shrink-': 'shrink-',
      'flex-grow': 'grow',
      'bg-gradient-to-': 'bg-linear-to-',
      'overflow-ellipsis': 'text-ellipsis',
      'decoration-slice': 'box-decoration-slice',
      'decoration-clone': 'box-decoration-clone',
      '[overflow-wrap:anywhere]': 'wrap-anywhere',
    }
    const styled = [...sourceFiles, ...listFiles(srcRoot, ['.css'])]
    const found = Object.entries(legacy).flatMap(([old, canonical]) => {
      const escaped = old.replace(/[[\]]/g, '\\$&')
      const pattern = new RegExp(`(?<![\\w-])${escaped}(?![a-z])`)
      return findLines(styled, pattern).map((location) => `${location} ${old} -> ${canonical}`)
    })
    expect(found, 'Replace each legacy Tailwind class with its canonical name.').toEqual([])
  })
})

describe('dependency and tooling guardrails', () => {
  const packageJson = JSON.parse(read(path.join(root, 'package.json'))) as {
    scripts: Record<string, string>
    dependencies: Record<string, string>
    devDependencies: Record<string, string>
  }
  const dependencies = Object.keys({ ...packageJson.dependencies, ...packageJson.devDependencies })

  it('stays on the agreed stack', () => {
    const excluded: [RegExp, string][] = [
      [/^(eslint|prettier)(-|$)|^@eslint\/|^@typescript-eslint\//, 'Biome formats and lints'],
      [/^(redux|@reduxjs\/|zustand)/, 'admin state stays in server data, URL and local state'],
      [/^(redis|ioredis|graphql|@apollo\/|@trpc\/)/, 'no Redis, GraphQL or tRPC'],
      [/^(sqlite3|better-sqlite3|@libsql\/)/, 'PostgreSQL is the only database, tests included'],
      [
        /^(react-icons|@heroicons\/|@tabler\/icons|@phosphor-icons\/|@radix-ui\/react-icons)/,
        'icons come from lucide-react',
      ],
    ]
    const found = dependencies.flatMap((name) =>
      excluded.filter(([pattern]) => pattern.test(name)).map(([, reason]) => `${name}: ${reason}`),
    )
    expect(found, 'Remove the dependency; see the reason next to it.').toEqual([])
    const configs = readdirSync(root).filter((name) =>
      /^(\.eslintrc|eslint\.config|\.prettierrc|prettier\.config)/.test(name),
    )
    expect(
      configs,
      'Delete ESLint/Prettier config; `biome.json` owns formatting and linting.',
    ).toEqual([])
  })

  it('keeps migrations out of push mode and the standalone asset copy in the web build', () => {
    const pushScripts = Object.entries(packageJson.scripts).filter(([, command]) =>
      /drizzle-kit\s+push/.test(command),
    )
    expect(
      pushScripts,
      'Schema changes go through `pnpm db:generate` and versioned migrations, never `drizzle-kit push`.',
    ).toEqual([])
    expect(
      packageJson.scripts['build:web'],
      '`build:web` must run scripts/prepare-standalone.ts, or the standalone server ships without static assets.',
    ).toMatch(/prepare-standalone\.ts/)
  })

  it('keeps archived prototypes, brand masters and historical records in contexta-resources', () => {
    const archived = [
      'resources/prototypes',
      'resources/brand',
      'resources/badges/prompts',
      'resources/wordbook-covers/prompts.md',
      'resources/fonts',
      'public/fonts',
      'docs/comet',
      'docs/openspec',
      'docs/architecture/product-site-deployment.md',
      'deploy/certbot/contexta-dns01-auth-hook.sh',
      '.scratch',
      'public/brand/edition-loom-mark.svg',
      'public/brand/edition-loom-reading-robot-v1.png',
    ]
    const tracked = execFileSync('git', ['ls-files', '--', ...archived], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean)
    expect(
      tracked,
      'These paths live in Olsondy/contexta-resources (prototypes under `assets/server/prototypes/`, brand and font masters under `assets/server/`, Comet, OpenSpec and `.scratch` under `archive/server/`); host runbooks and provider-specific host scripts live under `ops/server/` in contexta-resources. Move the files there and `git rm` them here.',
    ).toEqual([])
  })

  it('serves fonts from the public assets origin instead of the repository (ADR 0119)', () => {
    const fontFiles = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((file) => /\.(woff2?|ttf|otf|ttc|eot)$/i.test(file))
    expect(
      fontFiles,
      'Fonts are not distributed with the repository: the browser loads them from the public assets origin and the server reads them from RENDER_FONTS_DIR (`pnpm fonts:install`). Tests use the synthetic fonts from scripts/fonts/generate-test-fonts.mjs.',
    ).toEqual(['test/fixtures/fonts/synthetic-cjk.ttf', 'test/fixtures/fonts/synthetic-latin.ttf'])

    const fontFaceUrls = [
      ...read(path.join(srcRoot, 'styles/globals.css')).matchAll(/@font-face\s*\{[^}]*\}/g),
    ].flatMap(([rule]) => [...rule.matchAll(/url\(\s*["']?([^"')]+)/g)].map(([, url]) => url))
    expect(fontFaceUrls.length).toBeGreaterThan(0)
    expect(
      fontFaceUrls.filter((url) => !url?.startsWith(`${publicAssetsOrigin}/fonts/`)),
      `Every @font-face in globals.css loads from ${publicAssetsOrigin}/fonts/, which the CSP font-src allows.`,
    ).toEqual([])
  })

  it('keeps runtime file paths traceable so standalone output stays small', () => {
    expect(
      findLines(sourceFiles, /\b(?:join|resolve)\(\s*process\.cwd\(\)\s*,\s*[^'"\s]/),
      'Start paths under process.cwd() with a string literal (`join(process.cwd(), "public", name)`). A variable right after process.cwd() makes Next.js file tracing copy the whole checkout, `.local/` credentials included, into the standalone output; resolve configurable directories without process.cwd().',
    ).toEqual([])
  })

  it('keeps host addresses out of the public tree', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], {
      cwd: root,
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean)
    const violations: string[] = []
    for (const file of tracked) {
      if (
        file.startsWith('public/') ||
        file === 'pnpm-lock.yaml' ||
        /\.(?:png|jpg|jpeg|webp|gif|ico|woff2?|ttf|otf|mp3|wav|pdf|zip)$/i.test(file) ||
        /(?:^|\/)(?:test|tests)\//.test(file) ||
        /\.test\./.test(file) ||
        /_test\.go$/.test(file)
      ) {
        continue
      }
      const absolute = path.join(root, file)
      // A tracked path can be pending removal from the working tree.
      if (!existsSync(absolute)) continue
      const content = readFileSync(absolute)
      if (content.includes(0)) continue
      for (const [index, line] of content.toString('utf8').split('\n').entries()) {
        for (const match of line.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)) {
          const address = match[0]
          const octets = address.split('.').map(Number)
          if (octets.some((octet) => octet > 255)) continue
          const [first, second, third] = octets
          if (
            first === 127 ||
            address === '0.0.0.0' ||
            (first === 192 && second === 0 && third === 2) ||
            (first === 198 && second === 51 && third === 100) ||
            (first === 203 && second === 0 && third === 113)
          ) {
            continue
          }
          violations.push(`${file}:${index + 1}: ${address}`)
        }
      }
    }
    expect(
      violations,
      'real host and LAN addresses belong in the private contexta-resources `ops/server/` runbooks; use an RFC 5737 address in examples.',
    ).toEqual([])
  })

  it('keeps real domains out of the deploy env templates', () => {
    const templates = listFiles(path.join(root, 'deploy/env'), ['.env.example'])
    expect(
      findLines(templates, /mycontexta\.com|editionloom\.com/i),
      'templates use `example.com`; real values are written on the host in `/etc/contexta/<environment>/`.',
    ).toEqual([])
  })

  it('keeps dated operation records out of the deployment guide', () => {
    expect(
      read(path.join(root, 'docs/architecture/deployment.md'))
        .split('\n')
        .filter((line) => /^#{1,6}\s+\d{4}-\d{2}-\d{2}/.test(line)),
      'Operation records go to contexta-resources `ops/server/runbooks/deployment-operations.md`; the guide describes the release model.',
    ).toEqual([])
  })

  it('creates test temporary directories under the OS temp directory', () => {
    expect(
      findLines(
        listFiles(path.join(root, 'test'), ['.ts']),
        /mkdtemp(?:Sync)?\(\s*(?:(?:path\.)?join\(\s*)?['"]\.?\.?\/?\.local/,
      ),
      'Git-ignored `.local/` does not exist in CI or a fresh checkout; create test temp directories with `mkdtempSync(join(tmpdir(), ...))`.',
    ).toEqual([])
  })

  it('tracks only .env.example at the root and the server templates under deploy/env', () => {
    const tracked = (pathspec: string) =>
      execFileSync('git', ['ls-files', '--', pathspec], { cwd: root, encoding: 'utf8' })
        .split('\n')
        .filter(Boolean)
        .sort()
    expect(
      tracked('.env*').filter((file) => !file.includes('/')),
      'The root tracks only `.env.example`. Server templates go to `deploy/env/<environment>.<runtime|migration>.env.example`; local credentials go to Git-ignored `.local/` (see scripts/db/README.md).',
    ).toEqual(['.env.example'])
    expect(
      tracked('deploy/env'),
      '`deploy/env/` holds exactly the staging/production runtime and migration templates listed in docs/architecture/deployment.md; restore or move them with `git mv`.',
    ).toEqual([
      'deploy/env/production.migration.env.example',
      'deploy/env/production.runtime.env.example',
      'deploy/env/staging.migration.env.example',
      'deploy/env/staging.runtime.env.example',
    ])
  })
})
