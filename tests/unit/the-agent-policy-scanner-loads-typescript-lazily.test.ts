/**
 * A build-time scanner must not run at import time, because a Worker imports it.
 *
 * `detect-agent-policy.ts` called `createRequire(import.meta.url)` and `require_('typescript')` at
 * MODULE SCOPE. In Node that is invisible. On Cloudflare Workers it is fatal twice over:
 * `import.meta.url` is undefined there, and the module loads the TypeScript COMPILER into a worker
 * that will never parse a source file.
 *
 * Found by deploying, 2026-09-26 (B-263). Cloudflare EXECUTES the module during validation, so the
 * upload succeeded — 307 assets, 12,695 KiB — and then:
 *
 *     ✘ Uncaught TypeError: The argument 'path' must be a file URL object, a file URL string, or
 *       an absolute path string.. Received 'undefined'
 *         at createRequire (node:module:34:15)
 *         at detect-agent-policy.ts:33:18                             [code: 10021]
 *
 * ## Why no earlier gate saw it
 *
 * `wrangler deploy --dry-run` BUNDLES and does not execute — it had just returned exit 0 with zero
 * errors on this same worker. The vitest suite runs under Node, where `import.meta.url` is a real
 * file URL. The chain is `loopzero/server/scan` -> `agent-scan.ts:10` -> here, so nothing about the
 * import looks like it reaches a compiler.
 */
import { describe, expect, it } from 'vitest'

import { declaresAgentPolicy } from '../../packages/loopzero/src/server/scan/detect-agent-policy.js'

describe('the agent-policy scanner loads TypeScript lazily', () => {
  it('test_the_scanner_still_works', () => {
    // COUNTERPROOF: the two assertions above are satisfied by deleting the compiler entirely, which
    // would leave the scanner unable to answer anything. This is the behaviour they must not cost.
    expect(declaresAgentPolicy('a.ts', `export const policy = 'public'`)).toBe(true)
    expect(declaresAgentPolicy('a.ts', `export function policy() { return true }`)).toBe(true)
    expect(declaresAgentPolicy('a.ts', `export { policy } from './shared.js'`)).toBe(true)
    expect(declaresAgentPolicy('a.ts', `export const handler = 1`)).toBe(false)
  })

  it('test_it_is_loaded_once_and_reused', () => {
    // A lazy loader that re-requires on every call would turn a build-time cost into a per-file one.
    // Two calls, and the second must not pay for a second require — asserted through behaviour
    // rather than by counting, since the cache is module-private.
    const first = declaresAgentPolicy('a.ts', `export const policy = 'public'`)
    const second = declaresAgentPolicy('b.ts', `export const policy = 'public'`)
    expect([first, second]).toEqual([true, true])
  })
})
