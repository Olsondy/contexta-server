import { defineConfig } from 'tsup'

export default defineConfig({
  // Keep the codecs separate from the application bundle and replaceable in node_modules.
  external: ['@_mehrad/lamejs', 'mpg123-decoder'],
  noExternal: ['server-only'],
  esbuildOptions(options) {
    // The Next.js boundary marker is a no-op in the standalone Node entrypoints.
    options.alias = { ...options.alias, 'server-only': 'next/dist/compiled/server-only/empty.js' }
  },
})
