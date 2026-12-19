#!/usr/bin/env node
// pnpm is the only package manager; npm or yarn would write a second lockfile.
import process from 'node:process'

if (!(process.env.npm_config_user_agent || '').startsWith('pnpm/')) {
  console.error(
    'Use pnpm (see packageManager in package.json). npm and yarn are not allowed in this repository.',
  )
  process.exit(1)
}
