/**
 * M32 / ADR-0044 D4 — the G1 dependency DAG is a TESTED invariant.
 *
 * `@getloopscale/loopzero-http` MUST NOT statically import `@getloopscale/loopzero-agents` (agents depends on http, never the
 * reverse — `rules/system-design-guardrails.md` G1). Authorizing TUI/MCP/Tauri as framework-core
 * surfaces (ADR-0044) makes a unit tempted to straddle both packages; this test guards the locked
 * direction so a straddling import cannot silently land. Composition of the HTTP shape + agent/tool
 * metadata happens at the `packages/loopzero` layer (which legally depends on both), never by http
 * reaching into agents.
 *
 * ALLOWED exception (documented): the guarded **dynamic** import of `@getloopscale/loopzero-agents` as an OPTIONAL
 * peer in `packages/http/src/app.ts` (`importFn('@getloopscale/loopzero-agents')`, hardcoded string, throws a
 * clear error when the peer is absent). A dynamic optional-peer bridge is not a static DAG edge
 * (dependency-cruiser treats it the same way) — this test asserts only the absence of STATIC
 * `import … from '@getloopscale/loopzero-agents'` edges.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const HTTP_SRC = resolve(__dirname, '../../packages/http/src')

/**
 * Line-based, ReDoS-safe detector for a static `import … from '@getloopscale/loopzero-agents(/…)'` — the hard DAG
 * edge G1 forbids. Ignores dynamic `import(...)`/`importFn(...)` (the documented optional-peer bridge)
 * because those are not `import … from` statements.
 */
function staticAgentsImports(src: string): string[] {
  const hits: string[] = []
  for (const raw of src.split('\n')) {
    const line = raw.trim()
    if (!line.startsWith('import ') && !line.startsWith('import{')) continue
    if (!line.includes(' from ')) continue // side-effect or bare import — not a from-edge
    if (
      line.includes("'@getloopscale/loopzero-agents'") ||
      line.includes('"@getloopscale/loopzero-agents"') ||
      line.includes("'@getloopscale/loopzero-agents/") ||
      line.includes('"@getloopscale/loopzero-agents/')
    ) {
      hits.push(line)
    }
  }
  return hits
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(full)) out.push(full)
  }
  return out
}

describe('G1 dependency DAG — @getloopscale/loopzero-http ↛ @getloopscale/loopzero-agents (ADR-0044 D4)', () => {
  it('packages/http/src has ZERO static imports from @getloopscale/loopzero-agents', () => {
    const offenders: string[] = []
    for (const file of walk(HTTP_SRC)) {
      const hits = staticAgentsImports(readFileSync(file, 'utf8'))
      if (hits.length > 0) {
        offenders.push(`${file.replace(HTTP_SRC, 'packages/http/src')}: ${hits.join(' | ')}`)
      }
    }
    // If this fails: a static http→agents import violates the locked G1 direction. Compose at the
    // packages/loopzero layer instead, or use the documented dynamic optional-peer bridge.
    expect(offenders).toEqual([])
  })

  it('packages/http/package.json declares NO dependency edge on @getloopscale/loopzero-agents', () => {
    // The oracle gap this test had, found while migrating a consumer.
    //
    // The two assertions above read `src`. They passed — and `@getloopscale/loopzero-http@1.0.0` shipped to npm
    // declaring `peerDependencies: { "@getloopscale/loopzero-agents": ">=0.47.0" }`. A gate whose name promises a
    // DAG direction while its oracle only reads import statements will report green over a manifest
    // that states the forbidden edge out loud. The manifest is the edge a package MANAGER sees, and
    // it is the one that reaches consumers: that peer is what dragged an old agents copy into every
    // install tree, which is how it was finally noticed.
    //
    // The range itself was the tell — `>=0.47.0` names `loopzero`'s version line, not `@getloopscale/loopzero-agents`
    // (major 8 at the time of writing), and is unbounded. It was never a compatibility statement.
    const manifest = JSON.parse(
      readFileSync(resolve(__dirname, '../../packages/http/package.json'), 'utf8'),
    ) as Record<string, Record<string, string> | undefined>

    const edges = ['dependencies', 'peerDependencies', 'optionalDependencies'].flatMap((field) =>
      Object.keys(manifest[field] ?? {})
        .filter((name) => name === '@getloopscale/loopzero-agents' || name.startsWith('@getloopscale/loopzero-agents/'))
        .map((name) => `${field}.${name}`),
    )

    // `devDependencies` is deliberately NOT checked: a dev-only edge does not reach a consumer's
    // install tree and is how http's own tests exercise the optional-peer bridge above.
    expect(edges).toEqual([])
  })

  it('the documented dynamic optional-peer bridge still exists (guarded, not a static edge)', () => {
    const app = readFileSync(join(HTTP_SRC, 'app.ts'), 'utf8')
    // Sanity: the ONLY agents reference in http is the guarded DYNAMIC import (ADR-0044 exception).
    // M53 changed the FORM of that bridge — `new Function('return import(…)')` became a native
    // `await import('@getloopscale/loopzero-agents')` — while preserving the invariant this test exists for: the
    // edge is dynamic (optional peer), never a static `import … from`. The native form is also what
    // let the agents branch of LoopZeroApp finally be TESTED (the Function trick was unresolvable by the
    // test runner, which is why that branch had shipped with no coverage at all).
    expect(app).toMatch(/(?:importFn|await import)\(\s*['"]@getloopscale\/loopzero-agents['"]\s*\)/)
  })
})
