/** OC-151: `loopclaw visitors` also grants and revokes through a Cloudflare Access email policy. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { openCloudflareVisitorAccess, startCloudflareVisitorSweeper } from '../src/webchat/cloudflare-visitors.js'
import { isGranted, visitorsCommand, visitorsPath } from '../src/webchat/visitors.js'
import { cleanScratch, harness } from './support/cli-harness.js'

afterEach(cleanScratch)

const ACCOUNT = 'acc0123'
const APP = 'app-4567'

interface Policy {
  id: string
  name: string
  decision: string
  include: Array<{ email?: { email: string } }>
  [field: string]: unknown
}

/**
 * The Cloudflare Access endpoints the grant touches, answering with the documented v4 envelope
 * (`{ success, errors, messages, result }`). Typed as `fetch` so the signature cannot drift.
 */
function cloudflare(options: { refuse?: boolean } = {}) {
  const policies = new Map<string, Policy>()
  const app = { id: APP, domain: 'chat.example.com', type: 'self_hosted', policies: [] as Array<{ id: string; precedence?: number }> }
  const ok = (result: unknown) => Response.json({ success: true, errors: [], messages: [], result, result_info: { page: 1, total_pages: 1 } })
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Policy) : undefined
    if (options.refuse === true)
      return Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }], messages: [], result: null }, { status: 403 })
    const base = `/client/v4/accounts/${ACCOUNT}/access`
    if (url.pathname === `${base}/policies` && method === 'GET') return ok([...policies.values()])
    if (url.pathname === `${base}/policies` && method === 'POST') {
      const created = { ...body!, id: `policy-${policies.size + 1}` }
      policies.set(created.id, created)
      return ok(created)
    }
    const id = url.pathname.startsWith(`${base}/policies/`) ? url.pathname.slice(`${base}/policies/`.length) : undefined
    if (id !== undefined && method === 'GET') return ok(policies.get(id))
    if (id !== undefined && method === 'PUT') {
      policies.set(id, { ...body!, id })
      return ok(policies.get(id))
    }
    if (id !== undefined && method === 'DELETE') {
      policies.delete(id)
      return ok({ id })
    }
    if (url.pathname === `${base}/apps/${APP}` && method === 'GET') return ok(app)
    if (url.pathname === `${base}/apps/${APP}` && method === 'PUT') {
      app.policies = (body as unknown as typeof app).policies
      return ok(app)
    }
    return Response.json({ success: false, errors: [{ code: 7003, message: 'No route for the URI' }], messages: [], result: null }, { status: 404 })
  }
  return { fetch: fetcher, policies, app }
}

function setup(fetcher: typeof fetch) {
  const stateDir = mkdtempSync(join(tmpdir(), 'cf-visitors-'))
  const env = {
    LOOPCLAW_STATE_DIR: stateDir,
    CLOUDFLARE_API_TOKEN: 'cf-token-value',
    LOOPCLAW_CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID: APP,
    LOOPCLAW_VISITOR_URL: 'https://chat.example.com',
  }
  let out = ''
  const stdout = new PassThrough()
  stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
  const io = { env, homeDir: stateDir, stdout, fetch: fetcher }
  return { io, env, output: () => out }
}

describe('loopclaw visitors with Cloudflare Access', () => {
  it('grants an email in the Access policy and prints the invitation with the note', async () => {
    const api = cloudflare()
    const { io, env, output } = setup(api.fetch)

    const code = await visitorsCommand(['grant', 'Guest@Example.com', '--for', '12h', '--note', 'Demo on Friday'], io)

    expect(code).toBe(0)
    const [policy] = [...api.policies.values()]
    expect(policy?.include).toEqual([{ email: { email: 'guest@example.com' } }])
    expect(api.app.policies.map((entry) => entry.id)).toEqual([policy?.id])
    expect(output()).toContain('You have visitor access to https://chat.example.com until')
    expect(output()).toContain('Note: Demo on Friday')
    expect(isGranted(visitorsPath(env), 'guest@example.com')).toBe(true)
  })

  it('revokes the email from the Access policy', async () => {
    const api = cloudflare()
    const { io, env } = setup(api.fetch)
    await visitorsCommand(['grant', 'guest@example.com', '--for', '1h'], io)

    expect(await visitorsCommand(['revoke', 'guest@example.com'], io)).toBe(0)

    expect(api.policies.size).toBe(0)
    expect(api.app.policies).toEqual([])
    expect(isGranted(visitorsPath(env), 'guest@example.com')).toBe(false)
  })

  it('records no local grant when Cloudflare refuses', async () => {
    const { io, env } = setup(cloudflare({ refuse: true }).fetch)

    await expect(visitorsCommand(['grant', 'guest@example.com', '--for', '1h'], io)).rejects.toThrow(
      /Cloudflare refused GET \/accounts\/acc0123\/access\/policies \(HTTP 403\): \[10000\] Authentication error/,
    )

    expect(isGranted(visitorsPath(env), 'guest@example.com')).toBe(false)
  })

  it('refuses a partial Cloudflare configuration, naming the missing variable', async () => {
    const h = harness()
    const env = { ...h.io.env, LOOPCLAW_STATE_DIR: mkdtempSync(join(tmpdir(), 'cf-visitors-')), CLOUDFLARE_API_TOKEN: 'cf-token-value' }

    const code = await runCli(['visitors', 'grant', 'guest@example.com', '--for', '1h'], { ...h.io, env })

    expect(code).toBe(1)
    expect(h.stderr()).toContain('LOOPCLAW_CLOUDFLARE_ACCOUNT_ID is not set')
    expect(h.stderr()).not.toContain('cf-token-value')
  })

  it('refuses a grant without --for', async () => {
    const h = harness()

    expect(await runCli(['visitors', 'grant', 'guest@example.com', '--note', 'hi'], h.io)).toBe(2)
  })

  it('has the instance sweep an expired visitor out of the Access policy', async () => {
    const api = cloudflare()
    const { io, env } = setup(api.fetch)
    await visitorsCommand(['grant', 'guest@example.com', '--for', '1m'], io)
    const lines: string[] = []
    const realNow = Date.now
    Date.now = () => realNow() + 2 * 60_000
    try {
      // Opened after the clock moved: the access reads Date.now as it is when created.
      const access = await openCloudflareVisitorAccess(env, io.homeDir, api.fetch)
      const sweeper = await startCloudflareVisitorSweeper(access!, (line) => lines.push(line))
      await sweeper.stop()
    } finally {
      Date.now = realNow
    }

    expect(lines).toEqual(['loopclaw: visitor access expired for guest@example.com'])
    expect(api.policies.size).toBe(0)
  })
})
