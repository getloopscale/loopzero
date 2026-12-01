import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  CloudflareApiError,
  createCloudflareAccessClient,
  createVisitorAccess,
  startVisitorExpirySweeper,
  VisitorAccessError,
} from '../../src/visitor-access/index.js'
import { fakeCloudflare } from './fake-cloudflare.js'

const ACCOUNT = 'acc0123'
const APP = 'app-4567'
const TOKEN = 'cf-token-value-should-never-leak'
const HOUR = 60 * 60 * 1000

function setup(start = Date.UTC(2026, 11, 1, 12)) {
  const cloudflare = fakeCloudflare(ACCOUNT, APP)
  const client = createCloudflareAccessClient({
    apiToken: TOKEN,
    accountId: ACCOUNT,
    fetch: cloudflare.fetch,
  })
  let clock = start
  const grantsFile = join(mkdtempSync(join(tmpdir(), 'visitors-')), 'state', 'visitors.json')
  const access = createVisitorAccess({
    client,
    appId: APP,
    grantsFile,
    appUrl: 'https://chat.example.com/',
    instructions: 'Choose "One-time PIN" on the sign-in page.',
    now: () => clock,
  })
  return {
    cloudflare,
    client,
    access,
    grantsFile,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

const emailsOf = (include: readonly Record<string, unknown>[]) =>
  include.map((rule) => (rule.email as { email?: string } | undefined)?.email)
const writes = (calls: readonly { method: string }[]) =>
  calls.filter((call) => call.method !== 'GET')

describe('createCloudflareAccessClient', () => {
  it('sends the token as a bearer header and reads every page of policies', async () => {
    const { cloudflare, client } = setup()
    for (let i = 0; i < 60; i += 1)
      cloudflare.policies.set(`p${i}`, {
        id: `p${i}`,
        name: `policy ${i}`,
        decision: 'allow',
        include: [],
      })

    const policies = await client.listPolicies()

    expect(policies).toHaveLength(60)
    expect(cloudflare.calls.map((call) => call.authorization)).toEqual([
      `Bearer ${TOKEN}`,
      `Bearer ${TOKEN}`,
    ])
  })

  it('turns an API error body into CloudflareApiError with its status and errors, without the token', async () => {
    const { cloudflare, client } = setup()
    cloudflare.failNext(/^GET .*\/apps\//, 403, [{ code: 10000, message: 'Authentication error' }])

    const failure = await client.getApplication(APP).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(CloudflareApiError)
    expect(failure).toMatchObject({
      code: 'cloudflare_rejected',
      status: 403,
      errors: [{ code: 10000, message: 'Authentication error' }],
      operation: `GET /accounts/${ACCOUNT}/access/apps/${APP}`,
    })
    expect((failure as Error).message).toContain('[10000] Authentication error')
    expect((failure as Error).message).not.toContain(TOKEN)
  })

  it('reports a network failure as cloudflare_unreachable', async () => {
    const client = createCloudflareAccessClient({
      apiToken: TOKEN,
      accountId: ACCOUNT,
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    })

    await expect(client.listPolicies()).rejects.toMatchObject({ code: 'cloudflare_unreachable' })
  })

  it('refuses a 200 answer that is not the API envelope as cloudflare_malformed', async () => {
    const client = createCloudflareAccessClient({
      apiToken: TOKEN,
      accountId: ACCOUNT,
      fetch: () => Promise.resolve(new Response('<html>login</html>', { status: 200 })),
    })

    await expect(client.listPolicies()).rejects.toMatchObject({ code: 'cloudflare_malformed' })
  })

  it('refuses an account id that could change the request path', () => {
    expect(() =>
      createCloudflareAccessClient({
        apiToken: TOKEN,
        accountId: '../zones',
        fetch: fakeCloudflare(ACCOUNT, APP).fetch,
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_option' }))
  })
})

describe('createVisitorAccess', () => {
  it('creates the visitor policy on the first grant and attaches it after the existing policies', async () => {
    const { cloudflare, access } = setup()

    await access.grant({ email: 'Guest@Example.com', ttlMs: 48 * HOUR })

    const [policy] = [...cloudflare.policies.values()]
    expect(policy).toMatchObject({
      name: 'Visitors (loopzero-managed)',
      decision: 'allow',
      include: [{ email: { email: 'guest@example.com' } }],
      session_duration: '1h',
    })
    expect(cloudflare.app.policies).toEqual([
      { id: 'owner-policy', precedence: 1 },
      { id: policy?.id, precedence: 2 },
    ])
    expect(cloudflare.app).toMatchObject({ domain: 'chat.example.com', session_duration: '24h' })
  })

  it('returns an invitation with the address, the expiry, the note and the instructions', async () => {
    const { access } = setup()

    const granted = await access.grant({
      email: 'guest@example.com',
      ttlMs: 48 * HOUR,
      note: 'Welcome to the demo',
    })

    expect(granted.renewed).toBe(false)
    expect(granted.invitation).toBe(
      [
        'You have visitor access to https://chat.example.com until 2026-12-03T12:00:00Z.',
        'Open https://chat.example.com and sign in as guest@example.com when Cloudflare Access asks who you are.',
        'Note: Welcome to the demo',
        'Choose "One-time PIN" on the sign-in page.',
      ].join('\n'),
    )
  })

  it('records the grant in a 0600 file with its note and expiry', async () => {
    const { access, grantsFile } = setup()

    await access.grant({ email: 'guest@example.com', ttlMs: 2 * HOUR, note: 'demo' })

    expect(JSON.parse(readFileSync(grantsFile, 'utf8'))).toEqual({
      version: 1,
      grants: [
        {
          email: 'guest@example.com',
          note: 'demo',
          grantedAt: Date.UTC(2026, 11, 1, 12),
          expiresAt: Date.UTC(2026, 11, 1, 14),
        },
      ],
    })
    expect(statSync(grantsFile).mode & 0o777).toBe(0o600)
  })

  it('adds a second visitor to the same policy and keeps a rule added by hand', async () => {
    const { cloudflare, access } = setup()
    await access.grant({ email: 'one@example.com', ttlMs: HOUR })
    const [policy] = [...cloudflare.policies.values()]
    policy!.include.push({ email_domain: { domain: 'partner.example' } })

    await access.grant({ email: 'two@example.com', ttlMs: HOUR })

    expect(cloudflare.policies.get(policy!.id)?.include).toEqual([
      { email: { email: 'one@example.com' } },
      { email_domain: { domain: 'partner.example' } },
      { email: { email: 'two@example.com' } },
    ])
    expect(cloudflare.policies.size).toBe(1)
  })

  it('renews a live grant by moving its expiry without touching the policy', async () => {
    const { cloudflare, access, advance } = setup()
    await access.grant({ email: 'guest@example.com', ttlMs: HOUR })
    advance(10 * 60 * 1000)
    const before = writes(cloudflare.calls).length

    const renewed = await access.grant({ email: 'guest@example.com', ttlMs: 5 * HOUR })

    expect(renewed.renewed).toBe(true)
    expect(access.list()).toEqual([
      expect.objectContaining({ email: 'guest@example.com', expiresAt: renewed.grant.expiresAt }),
    ])
    expect(writes(cloudflare.calls)).toHaveLength(before)
  })

  it('revoking the last visitor detaches and deletes the policy and forgets the grant', async () => {
    const { cloudflare, access } = setup()
    await access.grant({ email: 'guest@example.com', ttlMs: HOUR })

    expect(await access.revoke('GUEST@example.com')).toBe(true)

    expect(cloudflare.policies.size).toBe(0)
    expect(cloudflare.app.policies).toEqual([{ id: 'owner-policy', precedence: 1 }])
    expect(access.list()).toEqual([])
  })

  it('revoking an email nobody granted changes nothing and answers false', async () => {
    const { cloudflare, access } = setup()
    await access.grant({ email: 'guest@example.com', ttlMs: HOUR })
    const before = writes(cloudflare.calls).length

    expect(await access.revoke('stranger@example.com')).toBe(false)
    expect(writes(cloudflare.calls)).toHaveLength(before)
  })

  it('keeps the grants file as it was when Cloudflare refuses the grant', async () => {
    const { cloudflare, access, grantsFile } = setup()
    await access.grant({ email: 'one@example.com', ttlMs: HOUR })
    const before = readFileSync(grantsFile, 'utf8')
    cloudflare.failNext(/^PUT .*\/policies\//, 400, [
      { code: 12130, message: 'access.api.error.invalid_request' },
    ])

    await expect(access.grant({ email: 'two@example.com', ttlMs: HOUR })).rejects.toBeInstanceOf(
      CloudflareApiError,
    )

    expect(readFileSync(grantsFile, 'utf8')).toBe(before)
  })

  it('keeps the grant recorded when Cloudflare refuses the revocation', async () => {
    const { cloudflare, access } = setup()
    await access.grant({ email: 'one@example.com', ttlMs: HOUR })
    await access.grant({ email: 'two@example.com', ttlMs: HOUR })
    cloudflare.failNext(/^PUT .*\/policies\//, 500, [{ code: 10001, message: 'internal error' }])

    await expect(access.revoke('one@example.com')).rejects.toMatchObject({
      code: 'cloudflare_rejected',
      status: 500,
    })

    expect(access.list().map((grant) => grant.email)).toContain('one@example.com')
  })

  it('sweeps only the expired visitors out of the policy', async () => {
    const { cloudflare, access, advance } = setup()
    await access.grant({ email: 'short@example.com', ttlMs: HOUR })
    await access.grant({ email: 'long@example.com', ttlMs: 3 * HOUR })
    advance(2 * HOUR)

    const removed = await access.sweepExpired()

    expect(removed).toEqual(['short@example.com'])
    expect(emailsOf([...cloudflare.policies.values()][0]!.include)).toEqual(['long@example.com'])
    expect(access.list().map((grant) => grant.email)).toEqual(['long@example.com'])
  })

  it('refuses to pick between two policies with the managed name', async () => {
    const { cloudflare, access } = setup()
    for (const id of ['a', 'b'])
      cloudflare.policies.set(id, {
        id,
        name: 'Visitors (loopzero-managed)',
        decision: 'allow',
        include: [],
      })

    await expect(access.grant({ email: 'guest@example.com', ttlMs: HOUR })).rejects.toMatchObject({
      code: 'policy_ambiguous',
    })
  })

  it.each(['not-an-email', 'a@b', 'two words@example.com'])(
    'refuses %s as invalid_email',
    async (email) => {
      const { access } = setup()

      await expect(access.grant({ email, ttlMs: HOUR })).rejects.toMatchObject({
        code: 'invalid_email',
      })
    },
  )

  it.each([0, -1, 1.5, 400 * 24 * HOUR])(
    'refuses a duration of %s ms as invalid_duration',
    async (ttlMs) => {
      const { access } = setup()

      await expect(access.grant({ email: 'guest@example.com', ttlMs })).rejects.toMatchObject({
        code: 'invalid_duration',
      })
    },
  )

  it('refuses an appUrl that is not https', () => {
    const cloudflare = fakeCloudflare(ACCOUNT, APP)
    const client = createCloudflareAccessClient({
      apiToken: TOKEN,
      accountId: ACCOUNT,
      fetch: cloudflare.fetch,
    })

    expect(() =>
      createVisitorAccess({
        client,
        appId: APP,
        grantsFile: join(mkdtempSync(join(tmpdir(), 'v-')), 'v.json'),
        appUrl: 'http://chat.example.com',
      }),
    ).toThrow(VisitorAccessError)
  })
})

describe('startVisitorExpirySweeper', () => {
  it('reports the emails each sweep removed', async () => {
    const { access, advance } = setup()
    await access.grant({ email: 'guest@example.com', ttlMs: HOUR })
    advance(2 * HOUR)
    const revoked: string[][] = []
    let resolveSwept: () => void = () => undefined
    const swept = new Promise<void>((resolve) => {
      resolveSwept = resolve
    })

    const sweeper = startVisitorExpirySweeper(access, {
      intervalMs: 60_000,
      onRevoked: (emails) => {
        revoked.push([...emails])
        resolveSwept()
      },
      onError: (error) => {
        throw error
      },
    })
    await swept
    await sweeper.stop()

    expect(revoked).toEqual([['guest@example.com']])
  })

  it('hands a failed sweep to onError', async () => {
    const failure = new VisitorAccessError('cloudflare_unreachable', 'down')
    const errors: unknown[] = []

    const sweeper = startVisitorExpirySweeper(
      { sweepExpired: () => Promise.reject(failure) },
      { onError: (error) => errors.push(error) },
    )
    await sweeper.stop()

    expect(errors).toEqual([failure])
  })
})
