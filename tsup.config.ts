import { defineConfig } from 'tsup'

export default defineConfig({
  // Keep the LGPL encoder replaceable, with its source and license in node_modules.
  external: ['@_mehrad/lamejs'],
  noExternal: ['server-only'],
  esbuildOptions(options) {
    // The Next.js boundary marker is a no-op in the standalone Node entrypoints.
    options.alias = { ...options.alias, 'server-only': 'next/dist/compiled/server-only/empty.js' }
  },
})
