/**
 * After a deploy, a tab opened before it asks for chunks the new build does not have. A target that
 * answers them with the document gives the browser HTML where it expects a module.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, onTestFinished } from 'vitest'

import { renderBunEntry } from '../../packages/loopzero/src/adapters/bun.js'
import { renderVercelConfigJson } from '../../packages/loopzero/src/adapters/vercel.js'
import { loadDeployedEntry } from '../integration/_helpers/drive-deployed-entry.js'

describe.each([false, true])('the Vercel routes of a build with ssr %s', (ssr) => {
  const { routes } = renderVercelConfigJson(undefined, { ssr })
  /** The rule that ends routing for a path no file matches: the first match after the files. */
  const ruleFor = (path: string) =>
    routes
      .slice(routes.findIndex((rule) => rule.handle === 'filesystem') + 1)
      .find((rule) => new RegExp(`^${rule.src ?? ''}$`).test(path))

  it('answer 404 for a chunk that is gone', () => {
    expect(ruleFor('/assets/page-OldHash1.js')).toMatchObject({
      status: 404,
      headers: { 'Cache-Control': 'no-store' },
    })
  })

  it.each(['/setup', '/assets/123', '/users/jane.doe'])('still send %s to the app', (path) => {
    expect(ruleFor(path)?.dest).toBe(ssr ? '/api' : '/index.html')
  })
})

describe('the Bun entry', () => {
  it('answers a plain 404 for a chunk that is gone', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'loopzero-missing-chunk-'))
    onTestFinished(() => rmSync(workspace, { recursive: true, force: true }))
    const drive = await loadDeployedEntry('bun', renderBunEntry(3000, {}), workspace)

    const chunk = await drive({ path: '/assets/page-OldHash1.js' })
    const route = await drive({ path: '/assets/123' })

    expect(chunk.status).toBe(404)
    expect(chunk.contentType).toContain('text/plain')
    // This workspace has no document to serve, so a client route falls through to the JSON 404.
    expect(route.contentType).toContain('application/json')
  })
})
