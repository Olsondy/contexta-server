import path from 'node:path'
import { type RenderFontRole, setRenderFontOverridesForTest } from '@/lib/render-fonts'

const fixtures = path.resolve(import.meta.dirname, 'fixtures/fonts')
const latin = path.join(fixtures, 'synthetic-latin.ttf')

/**
 * The real render fonts are not in the repository (ADR 0119), so tests draw with synthetic
 * fixtures. Setting RENDER_FONTS_DIR (e.g. `RENDER_FONTS_DIR=.local/fonts pnpm test` after
 * `pnpm fonts:install`) runs the same tests against the real fonts instead.
 */
export const testRenderFontOverrides: Partial<Record<RenderFontRole, string>> | null =
  process.env.RENDER_FONTS_DIR?.trim()
    ? null
    : {
        'latin-medium': latin,
        'latin-bold': latin,
        'cjk-bold': path.join(fixtures, 'synthetic-cjk.ttf'),
      }

setRenderFontOverridesForTest(testRenderFontOverrides)
