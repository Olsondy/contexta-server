import { existsSync } from 'node:fs'
import { isIPv4, isIPv6 } from 'node:net'
import { join } from 'node:path'
import {
  IPv4,
  IPv6,
  loadHeaderFromFile,
  loadVectorIndexFromFile,
  newWithVectorIndex,
  type Searcher,
  versionFromHeader,
} from 'ip2region.js'
import { logger } from '@/lib/logger'
import { type NetworkRegion, parseIpRegion } from '@/modules/learner-identity/network-region'

export type IpRegionResolver = (ipAddress: string) => Promise<NetworkRegion | null>

type SearcherSlot = { searcher: Searcher | null } | undefined

/**
 * Resolves login locations offline from the ip2region xdb files in `dataDirectory` (ADR 0072).
 * Each searcher opens lazily on first use; a missing or incompatible file disables that address
 * family and is logged once, so login never fails because location data is unavailable.
 */
export function createIpRegionResolver(dataDirectory: string): IpRegionResolver {
  let v4: SearcherSlot
  let v6: SearcherSlot

  function open(fileName: string, version: typeof IPv4): Searcher | null {
    const path = join(dataDirectory, fileName)
    try {
      if (!existsSync(path)) {
        logger.warn({ fileName }, 'IP region data is not installed; login locations stay empty')
        return null
      }
      if (versionFromHeader(loadHeaderFromFile(path))?.id !== version.id) {
        logger.error({ fileName }, 'IP region data does not match its address family')
        return null
      }
      return newWithVectorIndex(version, path, loadVectorIndexFromFile(path))
    } catch (error) {
      logger.error({ error, fileName }, 'IP region data could not be opened')
      return null
    }
  }

  return async (ipAddress) => {
    let searcher: Searcher | null = null
    if (isIPv4(ipAddress)) {
      v4 ??= { searcher: open('ip2region_v4.xdb', IPv4) }
      searcher = v4.searcher
    } else if (isIPv6(ipAddress)) {
      v6 ??= { searcher: open('ip2region_v6.xdb', IPv6) }
      searcher = v6.searcher
    }
    if (!searcher) return null
    try {
      return parseIpRegion(await searcher.search(ipAddress))
    } catch (error) {
      logger.warn({ error }, 'IP region lookup failed')
      return null
    }
  }
}

const resolversByDirectory = new Map<string, IpRegionResolver>()

/** One resolver per data directory and process, so file handles are opened only once. */
export function getIpRegionResolver(dataDirectory: string): IpRegionResolver {
  let resolver = resolversByDirectory.get(dataDirectory)
  if (!resolver) {
    resolver = createIpRegionResolver(dataDirectory)
    resolversByDirectory.set(dataDirectory, resolver)
  }
  return resolver
}
