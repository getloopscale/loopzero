import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  createSessionShareRoutes,
  openSessionShareStore,
  type SessionShareStore,
  type SessionSnapshot,
} from '../../src/session-share/index.js'

const TOKEN = 'an-api-token-of-sixteen-plus'
const DAY = 86_400_000
const BASE = 'https://claw.example'

const snapshot: SessionSnapshot = {
  version: 1,
  title: 'Fix <b>login</b>',
  source: 'loopclaw',
  owner: 'ana',
  participants: ['bo'],
  updatedAt: '2026-11-30T10:00:00.000Z',
  messages: [
    { role: 'user', text: '<script>alert(1)</script>' },
    { role: 'assistant', text: 'Done.', toolCalls: [{ name: 'shell_exec', output: 'ok' }] },
  ],
  toolCallCount: 1,
  truncated: false,
}

function setup(apiToken: string | null = TOKEN) {
  const store: SessionShareStore = openSessionShareStore({
    file: join(mkdtempSync(join(tmpdir(), 'share-routes-')), 'shares.json'),
  })
  const routes = createSessionShareRoutes({
    store,
    ...(apiToken === null ? {} : { apiToken }),
    assistantLabel: 'Claw',
  })
  return { store, routes }
}

const api = (path: string, init: RequestInit = {}, token: string | null = TOKEN): Request =>
  new Request(`${BASE}${path}`, {
    ...init,
    headers: {
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      'content-type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
  })

describe('createSessionShareRoutes', () => {
  it('serves a published share as a read-only page with every text escaped and no script allowed', async () => {
    const { store, routes } = setup()
    const share = await store.publish(snapshot, { ttlMs: DAY })
    expect(routes.pageUrl(`${BASE}/claw/`, share.id)).toBe(`${BASE}/claw/share/${share.id}`)
    const response = await routes.handle(new Request(`${BASE}/share/${share.id}`))
    expect(response?.status).toBe(200)
    expect(response?.headers.get('content-security-policy')).toMatch(
      /default-src 'none'; style-src 'sha256-/,
    )
    expect(response?.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    const html = await response!.text()
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('<title>Fix &lt;b&gt;login&lt;/b&gt;</title>')
    expect(html).toContain('Claw')
    const asJson = await routes.handle(new Request(`${BASE}/share/${share.id}.json`))
    expect(await asJson?.json()).toEqual(snapshot)
  })

  it('answers 404 for an unknown, revoked or malformed id, and undefined off its paths', async () => {
    const { store, routes } = setup()
    const share = await store.publish(snapshot, { ttlMs: DAY })
    await store.revoke(share.id)
    expect((await routes.handle(new Request(`${BASE}/share/${share.id}`)))?.status).toBe(404)
    expect((await routes.handle(new Request(`${BASE}/share/${'x'.repeat(32)}`)))?.status).toBe(404)
    expect((await routes.handle(new Request(`${BASE}/share/a/b`)))?.status).toBe(404)
    expect(await routes.handle(new Request(`${BASE}/elsewhere`))).toBeUndefined()
  })

  it('receives a snapshot with the bearer token, lists it by person, reads it and revokes it', async () => {
    const { routes } = setup()
    const posted = await routes.handle(
      api('/api/v1/shared-sessions', { method: 'POST', body: JSON.stringify(snapshot) }),
    )
    expect(posted?.status).toBe(201)
    const { id, path } = (await posted!.json()) as { id: string; path: string }
    expect(path).toBe(`/share/${id}`)
    const forBo = (await (await routes.handle(
      api('/api/v1/shared-sessions?person=bo'),
    ))!.json()) as { sessions: { id: string }[] }
    expect(forBo.sessions.map((entry) => entry.id)).toEqual([id])
    const forCy = (await (await routes.handle(
      api('/api/v1/shared-sessions?person=cy'),
    ))!.json()) as { sessions: unknown[] }
    expect(forCy.sessions).toEqual([])
    const read = await routes.handle(api(`/api/v1/shared-sessions/${id}`))
    expect(((await read!.json()) as { snapshot: SessionSnapshot }).snapshot.title).toBe(
      snapshot.title,
    )
    expect(
      (await routes.handle(api(`/api/v1/shared-sessions/${id}`, { method: 'DELETE' })))?.status,
    ).toBe(200)
    expect((await routes.handle(new Request(`${BASE}/share/${id}`)))?.status).toBe(404)
  })

  it('refuses the API without the token, an invalid snapshot, and a body over the limit', async () => {
    const { routes } = setup()
    const anonymous = await routes.handle(
      api('/api/v1/shared-sessions', { method: 'POST', body: JSON.stringify(snapshot) }, null),
    )
    expect(anonymous?.status).toBe(401)
    expect(
      (
        await routes.handle(
          api(
            '/api/v1/shared-sessions',
            { method: 'POST', body: JSON.stringify(snapshot) },
            'wrong-token-wrong-token',
          ),
        )
      )?.status,
    ).toBe(401)
    const invalid = await routes.handle(
      api('/api/v1/shared-sessions', {
        method: 'POST',
        body: JSON.stringify({ ...snapshot, version: 9 }),
      }),
    )
    expect(invalid?.status).toBe(400)
    expect(((await invalid!.json()) as { error: { code: string } }).error.code).toBe(
      'invalid_snapshot',
    )
    const huge = await routes.handle(
      api('/api/v1/shared-sessions', { method: 'POST', body: 'x'.repeat(300_000) }),
    )
    expect(huge?.status).toBe(413)
    expect(
      (await routes.handle(api('/api/v1/shared-sessions', { method: 'PUT', body: '{}' })))?.status,
    ).toBe(405)
  })

  it('has no API without a token', async () => {
    const { routes } = setup(null)
    expect(
      (
        await routes.handle(
          api('/api/v1/shared-sessions', { method: 'POST', body: JSON.stringify(snapshot) }),
        )
      )?.status,
    ).toBe(404)
  })

  it('refuses a short token and a relative path', () => {
    const { store } = setup()
    expect(() => createSessionShareRoutes({ store, apiToken: 'short' })).toThrow(/at least 16/)
    expect(() => createSessionShareRoutes({ store, sharePath: 'share' })).toThrow(/absolute path/)
  })
})
