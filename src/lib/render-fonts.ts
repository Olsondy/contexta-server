import 'server-only'
import path from 'node:path'
import * as fontkit from 'fontkit'

/**
 * Fonts the server draws with when it renders images (ADR 0119). They are not in the repository:
 * `pnpm fonts:install` (local) or `scripts/deploy/install-render-fonts.sh` (hosts) puts them into
 * `RENDER_FONTS_DIR`.
 */
export const renderFontFiles = {
  'latin-medium': 'satoshi-latin-500-normal.woff2',
  'latin-bold': 'satoshi-latin-700-normal.woff2',
  'cjk-bold': 'tsanger-yuyang-W05-700.woff2',
} as const
export type RenderFontRole = keyof typeof renderFontFiles

const defaultDirectory = '.local/fonts'

export class RenderFontUnavailableError extends Error {
  readonly role: RenderFontRole
  readonly filePath: string

  constructor(role: RenderFontRole, filePath: string, options?: { cause?: unknown }) {
    super(
      `Render font ${renderFontFiles[role]} is unavailable at ${filePath}; run \`pnpm fonts:install\` or point RENDER_FONTS_DIR at the installed fonts.`,
      options,
    )
    this.name = 'RenderFontUnavailableError'
    this.role = role
    this.filePath = filePath
  }
}

let overrides: Partial<Record<RenderFontRole, string>> | null = null
const opened = new Map<string, fontkit.Font>()

function renderFontPath(role: RenderFontRole) {
  const override = overrides?.[role]
  if (override) return override
  const directory = process.env.RENDER_FONTS_DIR?.trim() || defaultDirectory
  // Resolved against the working directory at runtime. Do not pass process.cwd() here: Next.js
  // file tracing would read it as "any file in the project" and copy the whole checkout,
  // `.local/` credentials included, into the standalone output.
  return path.resolve(directory, renderFontFiles[role])
}

/**
 * Opens a render font synchronously and keeps it for the life of the process. A missing font is
 * not cached, so installing the fonts takes effect without a restart.
 */
export function openRenderFont(role: RenderFontRole): fontkit.Font {
  const filePath = renderFontPath(role)
  const cached = opened.get(filePath)
  if (cached) return cached
  let font: ReturnType<typeof fontkit.openSync>
  try {
    font = fontkit.openSync(filePath)
  } catch (error) {
    throw new RenderFontUnavailableError(role, filePath, { cause: error })
  }
  if (!('layout' in font)) throw new Error(`Expected a single font in ${filePath}`)
  opened.set(filePath, font)
  return font
}

/** Tests draw with the synthetic fixtures under `test/fixtures/fonts/`; `null` restores the directory. */
export function setRenderFontOverridesForTest(
  next: Partial<Record<RenderFontRole, string>> | null,
) {
  overrides = next
}
