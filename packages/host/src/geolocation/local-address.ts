/* eslint-disable sonarjs/no-hardcoded-ip --
   these literals are the reserved ranges themselves (RFC 1918, RFC 6598, RFC 3927, RFC 4193,
   RFC 4291), the data this module exists to recognise, not addresses it connects to */
import { BlockList, isIP } from 'node:net'

/**
 * Ranges no public city database places: loopback, private (RFC 1918), carrier-grade NAT
 * (RFC 6598), link-local, "this network", and their IPv6 counterparts (unique local, link-local,
 * loopback, unspecified).
 */
const LOCAL_RANGES = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  LOCAL_RANGES.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const) {
  LOCAL_RANGES.addSubnet(network, prefix, 'ipv6')
}

const MAPPED_V4_PREFIX = '::ffff:'

/**
 * The address in the form a lookup uses, or `undefined` when `value` is not an IP address. An
 * IPv4-mapped IPv6 address (`::ffff:203.0.113.7`, what a dual-stack socket reports) becomes the
 * IPv4 address, and a zone id (`fe80::1%eth0`) is dropped.
 */
export function normalizeAddress(value: string): { address: string; family: 4 | 6 } | undefined {
  const trimmed = value.trim()
  if (trimmed.toLowerCase().startsWith(MAPPED_V4_PREFIX)) {
    const mapped = trimmed.slice(MAPPED_V4_PREFIX.length)
    if (isIP(mapped) === 4) return { address: mapped, family: 4 }
  }
  const unzoned = trimmed.replace(/%[\w.-]+$/, '')
  const family = isIP(unzoned)
  if (family === 4) return { address: unzoned, family: 4 }
  if (family === 6) return { address: unzoned.toLowerCase(), family: 6 }
  return undefined
}

/** Whether `address` (already normalized) is on a local or private network. */
export function isLocalAddress(address: string, family: 4 | 6): boolean {
  return LOCAL_RANGES.check(address, family === 4 ? 'ipv4' : 'ipv6')
}
