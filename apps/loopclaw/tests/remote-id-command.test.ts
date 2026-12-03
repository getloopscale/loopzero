import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { buildInviteLink, parseRecoveryKit } from 'loopzero-remote'
import { describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { harness, scratchDir } from './support/cli-harness.js'

const TOKEN = 'owner-control-token-of-at-least-32-chars'

interface Recorded {
  readonly url: string
  readonly method: string
  readonly body: unknown
  readonly authorization: string | null
}

/** A `fetch` that records each request and answers it with `answer`, typed as the global one. */
function recordingFetch(answer: (url: string, method: string) => Response): { fetch: typeof fetch; requests: Recorded[] } {
  const requests: Recorded[] = []
  const fake: typeof fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    requests.push({ url, method, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, authorization: headers.get('authorization') })
    return answer(url, method)
  }
  return { fetch: fake, requests }
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function id(args: readonly string[], fetchImpl?: typeof fetch, extraEnv: Record<string, string> = {}): Promise<{ code: number; out: string; err: string }> {
  const run = harness()
  Object.assign(run.io.env, { LOOPCLAW_CONTROL_TOKEN: TOKEN, LOOPCLAW_PORT: '8787', ...extraEnv })
  const io = fetchImpl === undefined ? run.io : { ...run.io, fetch: fetchImpl }
  const code = await runCli(['id', ...args], io)
  return { code, out: run.stdout(), err: run.stderr() }
}

describe('loopclaw id init', () => {
  it('prints the recovery kit once on stdout, the fingerprint on stderr, and refuses a second init', async () => {
    const state = scratchDir()
    const first = await id(['init'], undefined, { LOOPCLAW_STATE_DIR: state })
    expect(first.code).toBe(0)
    const kit = first.out.trim()
    expect(() => parseRecoveryKit(kit)).not.toThrow()
    expect(first.err).toMatch(/instance \S+ created/)
    expect(first.err).not.toContain(kit)
    for (const name of readdirSync(join(state, 'remote'))) expect(readFileSync(join(state, 'remote', name), 'utf8')).not.toContain(kit)
    const second = await id(['init'], undefined, { LOOPCLAW_STATE_DIR: state })
    expect(second.code).not.toBe(0)
    expect(second.err).toContain('already holds remote-access state')
  })

  it('names LOOPCLAW_STATE_DIR when it is missing', async () => {
    const result = await id(['init'])
    expect(result.code).not.toBe(0)
    expect(result.err).toContain('LOOPCLAW_STATE_DIR')
  })
})

describe('loopclaw id owner verbs', () => {
  it('prints the usage for a missing or unknown verb', async () => {
    for (const args of [[], ['frobnicate'], ['approve', 'only-one'], ['status', 'extra']]) {
      const result = await id(args)
      expect(result.code, args.join(' ')).not.toBe(0)
      expect(result.err).toContain('loopclaw id: expected one of')
    }
  })

  it('asks for a node invite with the label and lifetime given, with the control token', async () => {
    const server = recordingFetch(() => json(201, { link: 'loopzero-remote://join#v=1', expires_at: 0 }))
    const result = await id(['invite', '--node', '--label', 'gpu box', '--ttl-minutes', '30'], server.fetch)
    expect(result.code).toBe(0)
    expect(result.out.trim()).toBe('loopzero-remote://join#v=1')
    expect(result.err).toContain('single use, expires 1970-01-01T00:00:00Z')
    expect(server.requests).toEqual([
      { url: 'http://127.0.0.1:8787/control/remote/invites', method: 'POST', body: { kind: 'node', role: 'node', label: 'gpu box', ttl_ms: 1_800_000 }, authorization: `Bearer ${TOKEN}` },
    ])
  })

  it('asks for a member invite labelled with its role when no label is given', async () => {
    const server = recordingFetch(() => json(201, { link: 'x', expires_at: 0 }))
    expect((await id(['invite', '--role', 'guest'], server.fetch)).code).toBe(0)
    expect(server.requests[0]?.body).toEqual({ kind: 'member', role: 'guest', label: 'guest' })
  })

  it.each([
    ['no role', ['invite'], 'give --role <operator|guest|viewer> or --node'],
    ['a role and --node', ['invite', '--node', '--role', 'guest'], 'give --role <operator|guest|viewer> or --node'],
    ['a lifetime that is not a number', ['invite', '--node', '--ttl-minutes', 'soon'], '--ttl-minutes expects a positive number'],
    ['a flag with no value', ['invite', '--role'], '--role expects a value'],
    ['an unknown flag', ['invite', '--node', '--forever'], 'unknown option --forever'],
    ['unlink without --yes', ['unlink'], 'confirm with --yes'],
    ['rebind without a kit file', ['rebind'], 'expected --kit-file <path>'],
  ])('refuses an invite or a verb with %s before calling the instance', async (_name, args, message) => {
    const server = recordingFetch(() => json(500, {}))
    const result = await id(args, server.fetch)
    expect(result.code).not.toBe(0)
    expect(result.err).toContain(message)
    expect(server.requests).toEqual([])
  })

  it('approves, denies and revokes through the instance', async () => {
    const server = recordingFetch((url) =>
      url.endsWith('/approve') ? json(200, { member: { label: 'gpu box', member_id: 'm-0123456789ab', kind: 'node', role: 'node' } }) : url.includes('/members/') ? new Response(null, { status: 204 }) : json(200, {}),
    )
    expect((await id(['approve', 'req-1', '123 456'], server.fetch)).out).toBe('Admitted gpu box as m-0123456789ab (node/node)\n')
    expect((await id(['deny', 'req-2'], server.fetch)).out).toBe('Denied req-2\n')
    expect((await id(['revoke', 'm-0123456789ab'], server.fetch)).out).toContain('Removed m-0123456789ab')
    expect(server.requests.map((request) => [request.method, request.url.replace('http://127.0.0.1:8787/control/remote', ''), request.body])).toEqual([
      ['POST', '/approve', { request_id: 'req-1', code: '123 456' }],
      ['POST', '/deny', { request_id: 'req-2' }],
      ['DELETE', '/members/m-0123456789ab', undefined],
    ])
  })

  it('lists members with how each one is connected, and pending requests', async () => {
    const listing = {
      status: { root_fingerprint: 'abcd-efgh', relay_url: null, binding_seq: 1, members: 2, pending: 1 },
      members: [
        { member_id: 'm-000000000001', kind: 'node', role: 'node', label: 'gpu box', connected: true, path: 'relay' },
        { member_id: 'm-000000000002', kind: 'member', role: 'guest', label: 'friend', connected: false },
      ],
      pending: [{ request_id: 'req-1', kind: 'member', role: 'operator', label: 'phone', peer_fingerprint: 'ffff', requested_at: 0 }],
    }
    const server = recordingFetch(() => json(200, listing))
    expect((await id(['members'], server.fetch)).out).toBe(
      'm-000000000001  node/node  "gpu box"  connected (relay)\nm-000000000002  member/guest  "friend"  not connected\n',
    )
    expect((await id(['pending'], server.fetch)).out).toBe('req-1  member/operator  "phone"  key ffff  since 1970-01-01T00:00:00Z\n')
    expect((await id(['status'], server.fetch)).out).toBe('instance abcd-efgh  relay none  binding 1  members 2  pending 1\n')
  })

  it('sends the kit file content to rebind and prints the notice', async () => {
    const kitFile = join(scratchDir(), 'kit.txt')
    writeFileSync(kitFile, 'the kit text\n')
    const server = recordingFetch(() => json(200, { notice: 'loopzero-remote://retarget#b=x', notified: 2 }))
    const result = await id(['rebind', '--kit-file', kitFile], server.fetch)
    expect(result.out).toBe('loopzero-remote://retarget#b=x\n')
    expect(result.err).toContain('2 connected devices followed it now')
    expect(server.requests[0]?.body).toEqual({ kit: 'the kit text' })
  })

  it.each([
    ['a refused token', () => new Response('no', { status: 401 }), 'refused the control token (HTTP 401)'],
    ['an instance without remote access', () => new Response('not found', { status: 404 }), 'set LOOPCLAW_REMOTE=on'],
    ['a refusal with a message', () => json(409, { error: 'code_mismatch', message: 'the code does not match' }), 'the instance refused: the code does not match'],
    ['a refusal without a body', () => new Response('', { status: 502 }), 'the instance refused: HTTP 502'],
    ['an answer that is not JSON', () => new Response('<html>', { status: 200 }), 'with a body that is not JSON'],
  ])('reports %s', async (_name, answer, message) => {
    const result = await id(['members'], recordingFetch(answer).fetch)
    expect(result.code).not.toBe(0)
    expect(result.err).toContain(message)
  })

  it('reports an instance it cannot reach, naming the address', async () => {
    const unreachable: typeof fetch = async () => Promise.reject(new TypeError('fetch failed'))
    const result = await id(['members'], unreachable)
    expect(result.code).not.toBe(0)
    expect(result.err).toContain('cannot reach the instance at http://127.0.0.1:8787/control/remote: fetch failed')
  })
})

describe('loopclaw worker join', () => {
  it('refuses a member invite before dialing anything', async () => {
    const link = buildInviteLink({
      kind: 'member',
      role: 'operator',
      instance_id: '1'.repeat(32),
      invite_id: '2'.repeat(32),
      secret: new Uint8Array(32).fill(3),
      server_key: '4'.repeat(64),
      root_fp: '5'.repeat(64),
      relay_url: 'https://relay.example.org/',
      addresses: [],
    })
    const run = harness()
    Object.assign(run.io.env, { LOOPCLAW_STATE_DIR: scratchDir() })
    const code = await runCli(['worker', 'join', link], run.io)
    expect(code).not.toBe(0)
    expect(run.stderr()).toContain('the link is a member invite; ask for a node invite')
  })

  it('refuses a malformed link as a usage error, naming what is wrong', async () => {
    const run = harness()
    Object.assign(run.io.env, { LOOPCLAW_STATE_DIR: scratchDir() })
    const code = await runCli(['worker', 'join', 'https://example.org/join'], run.io)
    expect(code).toBe(2)
    expect(run.stderr()).toContain('loopclaw worker join: invite link: it must start with loopzero-remote://join#')
  })
})

describe('loopclaw id join', () => {
  it('reports a malformed link with its code instead of a stack trace', async () => {
    const result = await id(['join', 'not-a-link'], undefined, { LOOPCLAW_STATE_DIR: scratchDir() })
    expect(result.code).toBe(1)
    expect(result.err).toContain('loopclaw: id join: invite link: it must start with loopzero-remote://join# (REMOTE_PROTOCOL)')
  })
})
