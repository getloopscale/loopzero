import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { generateEntryClient } from '../../packages/loopzero/src/router/entry.js'
import {
  loadVirtualModule,
  resolveVirtualModuleId,
  type VirtualModuleIds,
} from '../../packages/loopzero/src/vite-plugin/virtual-modules-hook.js'

/**
 * zod 4 probes for `eval` with `new Function("")` the first time it builds an object schema, and the
 * default CSP refuses it, so the browser files a `script-src` report on every page load. The client
 * entry turns on `jitless` to skip the probe, but a statement in the entry's body runs after every
 * module it imports: `loopzero-ui` and the pages behind the route manifest build their schemas while
 * they are imported, before that statement (#88).
 *
 * These tests run the entry's import graph in a real ESM loader, with the `Function` constructor
 * refusing like that CSP and counting the attempts, which is what the browser reports on.
 */

const ids: VirtualModuleIds = {
  VIRTUAL_ENTRY_ID: '/@loopzero/entry',
  RESOLVED_ENTRY_ID: '\0@loopzero/entry',
  VIRTUAL_MANIFEST_ID: '/@loopzero/route-manifest',
  RESOLVED_MANIFEST_ID: '\0@loopzero/route-manifest',
  VIRTUAL_ENTRY_SERVER_ID: '/@loopzero/entry-server',
  RESOLVED_ENTRY_SERVER_ID: '\0@loopzero/entry-server',
  VIRTUAL_RUNTIME_CONFIG_ID: '/@loopzero/runtime-config',
  RESOLVED_RUNTIME_CONFIG_ID: '\0@loopzero/runtime-config',
}

const zodUrl = pathToFileURL(createRequire(import.meta.url).resolve('zod')).href

/** Counts `new Function` attempts and refuses each, as a CSP without `unsafe-eval` does. */
const REFUSING_CSP = [
  'let attempts = 0',
  'globalThis.Function = new Proxy(globalThis.Function, { construct() { attempts += 1; throw new EvalError("refused by the content security policy") } })',
  'process.on("exit", () => process.stdout.write(String(attempts)))',
].join('\n')

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lz-zod-jitless-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function importSpecifiers(entry: string): string[] {
  return entry
    .split('\n')
    .filter((line) => line.startsWith('import '))
    .map((line) => /['"]([^'"]+)['"]$/.exec(line)?.[1] ?? '')
}

/** What one of the entry's imports becomes in the test graph; see {@link attemptsWhileImporting}. */
function sourceFor(specifier: string): string {
  if (specifier === 'zod') return `import '${zodUrl}'`
  const resolved = resolveVirtualModuleId(specifier, ids)
  const virtual =
    resolved === undefined || specifier === ids.VIRTUAL_MANIFEST_ID
      ? undefined
      : loadVirtualModule(resolved, {
          ids,
          appDir: dir,
          ssrEnabled: false,
          streamingEnabled: false,
          loopZeroUI: undefined,
          transformer: undefined,
        })
  if (virtual !== undefined) return virtual.replaceAll(`from 'zod'`, `from '${zodUrl}'`)
  return `import { z } from '${zodUrl}'\nz.object({ kind: z.string() }).parse({ kind: 'x' })`
}

/**
 * The entry's imports, in order, as files: a LoopZero virtual module that has a source becomes that
 * source, `zod` stays `zod`, and every other import becomes a module that builds and parses an object
 * schema while it is imported, as `loopzero-ui` and the pages do. Returns the `new Function`
 * attempts the run made.
 */
function attemptsWhileImporting(specifiers: readonly string[]): number {
  const lines = specifiers.map((specifier, index) => {
    const file = join(dir, `module-${String(index)}.mjs`)
    const source = sourceFor(specifier)
    writeFileSync(file, source)
    return `import '${pathToFileURL(file).href}'`
  })
  const entry = join(dir, 'entry.mjs')
  writeFileSync(entry, lines.join('\n'))
  const out = execFileSync(
    process.execPath,
    ['--import', `data:text/javascript,${encodeURIComponent(REFUSING_CSP)}`, entry],
    { encoding: 'utf8' },
  )
  return Number(out.trim())
}

describe('the client entry turns zod jitless before any module it imports runs', () => {
  it.each([true, false])(
    'test_no_module_the_entry_imports_tries_the_Function_constructor (ssr=%s)',
    (ssr) => {
      expect(attemptsWhileImporting(importSpecifiers(generateEntryClient(ssr)))).toBe(0)
    },
  )

  it('test_the_same_imports_without_jitless_first_try_the_Function_constructor', () => {
    // The counter-proof: with the jitless module moved last, the probe runs and the count sees it.
    const specifiers = importSpecifiers(generateEntryClient(false))
    const jitless = specifiers.filter((specifier) => specifier.includes('zod-jitless'))
    expect(jitless).toHaveLength(1)
    const rest = specifiers.filter((specifier) => !specifier.includes('zod-jitless'))
    expect(attemptsWhileImporting([...rest, ...jitless])).toBeGreaterThan(0)
  })
})
