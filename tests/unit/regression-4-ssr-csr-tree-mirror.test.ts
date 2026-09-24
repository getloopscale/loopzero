import { describe, it, expect } from 'vitest'
import { generateEntryClient } from '../../packages/loopzero/src/router/entry.js'
import { generateEntryServer } from '../../packages/loopzero/src/router/entry-server.js'

/**
 * Regression for nextjs-maturity T1.4.
 *
 * Original bug (previous session): entry-server emitted
 *   `React.createElement(StaticRouterProvider, { router, context })`
 * directly, while entry-client wrapped its RouterProvider in
 *   `LoopZeroUIProvider > Suspense > RouterProvider`.
 *
 * Trees diverged → React detected hydration mismatch → silently fell back
 * to client-only render → every onClick handler attached during hydration
 * was lost.
 *
 * These tests pin the wrap sequence so the trees stay structurally
 * identical (only the leaf component — Static vs Browser router — may
 * differ, which is correct).
 */

/**
 * Walk a generated entry-{server|client} string and extract the sequence
 * of React.createElement(NAME) wrappers from outermost to innermost.
 * Stops at the router leaf.
 */
function extractWrapSequence(generatedJs: string): string[] {
  // Match patterns like `React.createElement(Name, { … }`
  const calls = [...generatedJs.matchAll(/React\.createElement\(\s*([A-Za-z]+)/g)]
  return calls.map((m) => m[1]!)
}

describe('T1.4 — SSR and CSR React trees mirror each other', () => {
  it('with loopZeroUI enabled: server tree wraps StaticRouterProvider in LoopZeroUIProvider + Suspense', () => {
    const server = generateEntryServer({ loopZeroUI: { theme: 'violet-forge' } })
    const seq = extractWrapSequence(server)
    // `NonceProvider` is SERVER-ONLY and outermost, and both facts are load-bearing. The nonce is
    // minted per request, so there is nothing for the client to provide; and it wraps everything
    // because `useNonce` must resolve for any component below, including the ones LoopZeroUI renders.
    expect(seq[0]).toBe('NonceProvider')
    expect(seq[1]).toBe('LoopZeroUIProvider')
    expect(seq[2]).toBe('Suspense')
    expect(seq[3]).toBe('StaticRouterProvider')
  })

  it('with loopZeroUI enabled: client tree wraps RouterProvider in LoopZeroUIProvider + Suspense', () => {
    const client = generateEntryClient(true, { loopZeroUI: { theme: 'violet-forge' } })
    const seq = extractWrapSequence(client)
    expect(seq[0]).toBe('LoopZeroUIProvider')
    expect(seq[1]).toBe('Suspense')
    expect(seq[2]).toBe('RouterProvider')
  })

  it('with loopZeroUI enabled: only the leaf component differs (StaticRouterProvider vs RouterProvider)', () => {
    const server = extractWrapSequence(generateEntryServer({ loopZeroUI: { theme: 'noir' } }))
    const client = extractWrapSequence(generateEntryClient(true, { loopZeroUI: { theme: 'noir' } }))
    // The trees differ in exactly two places now, and naming both is the point of this case:
    // the leaf (Static vs plain RouterProvider), and the server-only `NonceProvider`. Asserting
    // the server's extra wrapper HERE rather than tolerating a length difference is what keeps a
    // third divergence from slipping in unnoticed.
    expect(server[0]).toBe('NonceProvider')
    expect(client).not.toContain('NonceProvider')
    // Strip the server-only wrapper and the leaf, then the wrappers must mirror.
    expect(server.slice(1, -1)).toEqual(client.slice(0, -1))
    expect(server[server.length - 1]).toBe('StaticRouterProvider')
    expect(client[client.length - 1]).toBe('RouterProvider')
  })

  it('theme value is consistent between server and client outputs', () => {
    const server = generateEntryServer({ loopZeroUI: { theme: 'paper' } })
    const client = generateEntryClient(true, { loopZeroUI: { theme: 'paper' } })
    expect(server).toContain("'paper'")
    expect(client).toContain("'paper'")
  })

  it('with loopZeroUI disabled: both trees start with Suspense (no LoopZeroUIProvider)', () => {
    const server = extractWrapSequence(generateEntryServer())
    const client = extractWrapSequence(generateEntryClient(true))
    expect(server).not.toContain('LoopZeroUIProvider')
    expect(client).not.toContain('LoopZeroUIProvider')
    // With LoopZeroUI off, the server still opens with `NonceProvider`: the nonce is independent of
    // which UI library renders below it. The client, having no per-request nonce, opens with
    // `Suspense` — which is the same asymmetry the case above names, measured with LoopZeroUI absent.
    expect(server[0]).toBe('NonceProvider')
    expect(server[1]).toBe('Suspense')
    expect(client[0]).toBe('Suspense')
  })
})
