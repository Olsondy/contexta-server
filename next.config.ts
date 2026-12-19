import type { NextConfig } from 'next'

const requestedBuildCpus = Number(process.env.CONTEXTA_BUILD_CPUS)
const buildCpus =
  Number.isInteger(requestedBuildCpus) && requestedBuildCpus > 0 ? requestedBuildCpus : undefined
const adminDevHostname = new URL(process.env.BETTER_AUTH_URL ?? 'http://127.0.0.1:3100').hostname

const securityHeaders = [
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=()',
  },
]

const nextConfig: NextConfig = {
  output: 'standalone',
  serverExternalPackages: ['@_mehrad/lamejs'],
  poweredByHeader: false,
  // The image optimizer's first request blocks sharp's SVG loader process-wide, which breaks the
  // titled wordbook covers (ADR 0101). Admin images are small static files and need no resizing.
  images: { unoptimized: true },
  // Learning priority suggestions read the word lists at runtime (ADR 0096); the Client API reads
  // the User Agreement files (ADR 0102).
  outputFileTracingIncludes: {
    '/dashboard/**': ['./resources/wordlists/*.csv', './resources/wordlists/*.txt'],
    '/api/v1/**': ['./resources/legal/user-agreement/*.md'],
  },
  // CI type-checks in its own job with the same route types (`next typegen` + `tsc`), so its
  // build job skips this duplicate pass. Every other build, releases included, still checks types.
  typescript: { ignoreBuildErrors: process.env.CONTEXTA_BUILD_SKIP_TYPECHECK === '1' },
  reactStrictMode: true,
  allowedDevOrigins: [...new Set(['127.0.0.1', adminDevHostname])],
  experimental: {
    ...(buildCpus ? { cpus: buildCpus } : {}),
    serverActions: { bodySizeLimit: '6mb' },
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/badge-assets/:assetPath*', destination: '/badge-image-files/:assetPath*' },
        { source: '/avatars/:assetPath*', destination: '/preset-avatar-files/:assetPath*' },
      ],
    }
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      {
        source: '/buddy-assets/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
          { key: 'Access-Control-Allow-Origin', value: '*' },
        ],
      },
    ]
  },
}

export default nextConfig
