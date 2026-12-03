import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  initRemoteState,
  type RemoteServer,
  type RemoteTransport,
  startRemoteServer,
} from 'loopzero-remote'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  assertRemoteWrite,
  type ConversationEntry,
  createConversationFeed,
  DEFAULT_REMOTE_ROLES,
  type FeedSessions,
  remoteAccessAdminRoute,
  RemoteReadOnlyError,
  remoteReadOnlyGuard,
  remoteRoleGrant,
  remoteWatchRoute,
} from '../../src/remote-access/index.js'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** How a control socket reports a turn's end; the feed reads only `ok` and `code`. */
type Outcome =
  | { readonly ok: true; readonly usage?: unknown }
  | { readonly ok: false; readonly code: string; readonly reason?: string }
interface StreamEvent {
  readonly type: string
  readonly [field: string]: unknown
}

const VIEWER = 'm-00000000000a'
const OPERATOR = 'm-00000000000b'
const ROLES: Record<string, string> = {
  [VIEWER]: 'viewer',
  [OPERATOR]: 'operator',
  'm-00000000000c': 'custom',
}

function request(
  method: string,
  path: string,
  peer: string,
  headers: Record<string, string> = {},
): Request {
  return new Request(`http://app.local${path}`, {
    method,
    headers: { 'x-loopzero-peer': peer, ...headers },
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }),
  })
}

describe('the viewer role', () => {
  it('watches and may not write, in the default policy', () => {
    expect(remoteRoleGrant('viewer')).toEqual({
      turns: 'none',
      worker: false,
      watch: true,
      readOnly: true,
    })
    expect(DEFAULT_REMOTE_ROLES.operator?.watch).toBe(true)
    expect(DEFAULT_REMOTE_ROLES.guest?.watch).toBeUndefined()
  })

  it('refuses a write with a typed error naming the role and the action', () => {
    let caught: unknown
    try {
      assertRemoteWrite('viewer', 'approve a tool')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RemoteReadOnlyError)
    expect(caught).toMatchObject({ code: 'read_only', role: 'viewer', action: 'approve a tool' })
    expect(() => assertRemoteWrite('operator', 'send a message')).not.toThrow()
  })
})

describe('remoteReadOnlyGuard', () => {
  function guarded(): {
    handler: ReturnType<typeof vi.fn>
    guard: (request: Request) => Promise<Response | undefined>
  } {
    const handler = vi.fn(async () => new Response('app'))
    const guard = remoteReadOnlyGuard(handler, {
      roleOf: (id) => ROLES[id],
      peerOf: (req) => req.headers.get('x-loopzero-peer'),
    })
    return { handler, guard }
  }

  it('refuses every write of a viewer before the app sees it', async () => {
    const { handler, guard } = guarded()
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await guard(request(method, '/approvals/abc', `remote:${VIEWER}`))
      expect(response?.status).toBe(403)
      expect(await response?.json()).toMatchObject({ error: 'read_only', role: 'viewer' })
    }
    expect(handler).not.toHaveBeenCalled()
  })

  it('lets a viewer read, an operator write, and a local request through untouched', async () => {
    const { handler, guard } = guarded()
    expect(await (await guard(request('GET', '/control/watch', `remote:${VIEWER}`)))?.text()).toBe(
      'app',
    )
    expect((await guard(request('POST', '/anything', `remote:${OPERATOR}`)))?.status).toBe(200)
    expect((await guard(request('POST', '/anything', '127.0.0.1')))?.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(3)
  })

  it('refuses a tunnel request whose member is gone, and a write by a role the policy does not name', async () => {
    const { handler, guard } = guarded()
    expect(await (await guard(request('GET', '/', 'remote:m-0000000000ff')))?.json()).toMatchObject(
      { error: 'unknown_member' },
    )
    expect(
      await (await guard(request('POST', '/', 'remote:m-00000000000c')))?.json(),
    ).toMatchObject({ error: 'unknown_role' })
    expect((await guard(request('GET', '/', 'remote:not-a-member-id')))?.status).toBe(403)
    expect(handler).not.toHaveBeenCalled()
  })
})

/** A transport with no peers: the owner route is exercised without a network. */
function idleTransport(): RemoteTransport {
  let release: () => void = () => undefined
  const closed = new Promise<void>((resolve) => (release = resolve))
  return {
    endpointId: 'a'.repeat(64),
    addressHints: () => ({ relayUrl: 'https://relay.example.org/', addresses: [] }),
    accept: async () => {
      await closed
      return undefined
    },
    connect: async () => {
      throw new Error('the idle transport dials nothing')
    },
    close: async () => release(),
  }
}

async function remoteServer(): Promise<RemoteServer> {
  const dir = mkdtempSync(join(tmpdir(), 'lz-host-viewer-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initRemoteState(dir, Date.now())
  const remote = await startRemoteServer({
    dir,
    transport: async () => idleTransport(),
    onTunnelStream: () => undefined,
  })
  cleanups.push(() => remote.close())
  return remote
}

describe('remoteAccessAdminRoute and a read-only member', () => {
  it('refuses every owner action to a viewer even with the owner token, and still lets it read', async () => {
    const remote = await remoteServer()
    const route = remoteAccessAdminRoute(remote, {
      path: '/control/remote',
      authorize: () => true,
      isLocal: () => false,
      remoteRoleOf: (req) =>
        ROLES[(req.headers.get('x-loopzero-peer') ?? '').replace('remote:', '')],
    })
    const peer = `remote:${VIEWER}`
    const invite = await route(request('POST', '/control/remote/invites', peer))
    expect(invite?.status).toBe(403)
    expect(await invite?.json()).toMatchObject({ error: 'read_only' })
    expect(
      (await route(request('DELETE', '/control/remote/members/m-0123456789ab', peer)))?.status,
    ).toBe(403)
    expect((await route(request('GET', '/control/remote', peer)))?.status).toBe(200)
    expect(
      (await route(request('POST', '/control/remote/approve', `remote:${OPERATOR}`)))?.status,
    ).toBe(400)
  })
})

describe('createConversationFeed', () => {
  it('records a turn of the runner it wraps, and the caller still gets every event', async () => {
    const feed = createConversationFeed({ now: () => 7 })
    const seen: StreamEvent[] = []
    const run = feed.watchRunner<StreamEvent, Outcome>(async (_message, emit) => {
      emit({ type: 'text_delta', content: 'hi' })
      emit({
        type: 'approval_required',
        toolName: 'shell_exec',
        callbackUrl: 'http://app/approve/secret',
      })
      return { ok: true }
    })

    expect(await run('hello', (event) => seen.push(event))).toEqual({ ok: true })

    expect(seen.map((event) => event.type)).toEqual(['text_delta', 'approval_required'])
    expect(seen[1]?.callbackUrl).toBe('http://app/approve/secret')
    expect(feed.entries()).toEqual<ConversationEntry[]>([
      { seq: 1, at: 7, kind: 'turn_started', message: 'hello' },
      { seq: 2, at: 7, kind: 'event', event: { type: 'text_delta', content: 'hi' } },
      {
        seq: 3,
        at: 7,
        kind: 'event',
        event: { type: 'approval_required', toolName: 'shell_exec' },
      },
      { seq: 4, at: 7, kind: 'turn_ended', ok: true },
    ])
  })

  it('records a failed or throwing turn as ended, and passes the error on', async () => {
    const feed = createConversationFeed()
    const failing = feed.watchRunner<StreamEvent, Outcome>(async () => ({
      ok: false,
      code: 'interrupted',
    }))
    await failing('one', () => undefined)
    const throwing = feed.watchRunner<StreamEvent, Outcome>(async () => {
      throw new Error('model down')
    })
    await expect(throwing('two', () => undefined)).rejects.toThrow('model down')
    expect(feed.entries().filter((entry) => entry.kind === 'turn_ended')).toMatchObject([
      { ok: false, code: 'interrupted' },
      { ok: false, code: 'turn_failed' },
    ])
  })

  it('tags session turns and leaves the store’s other methods as they were', async () => {
    const feed = createConversationFeed()
    class Store implements FeedSessions<StreamEvent, Outcome> {
      readonly interrupted: string[] = []
      async run(
        _session: string,
        message: string,
        emit: (event: StreamEvent) => void,
        _owner: object,
      ): Promise<Outcome> {
        emit({ type: 'text_delta', content: message.toUpperCase() })
        return { ok: true }
      }
      interrupt(session: string): 'cancelled' {
        this.interrupted.push(session)
        return 'cancelled'
      }
    }
    const store = new Store()
    const watched = feed.watchSessions<StreamEvent, Outcome, Store>(store)
    await watched.run('s1', 'abc', () => undefined, {})
    expect(watched.interrupt('s1')).toBe('cancelled')
    expect(store.interrupted).toEqual(['s1'])
    expect(feed.entries().every((entry) => entry.session === 's1')).toBe(true)
  })

  it('keeps at most maxEntries, and reports a watcher that throws without breaking the turn', async () => {
    const lines: string[] = []
    const feed = createConversationFeed({ maxEntries: 2, report: (line) => lines.push(line) })
    feed.subscribe(() => {
      throw new Error('watcher broke')
    })
    const run = feed.watchRunner<StreamEvent, Outcome>(async (_m, emit) => {
      emit({ type: 'text_delta', content: 'x' })
      return { ok: true }
    })
    expect(await run('m', () => undefined)).toEqual({ ok: true })
    expect(feed.entries().map((entry) => entry.seq)).toEqual([2, 3])
    expect(lines[0]).toMatch(/watcher failed on entry 1: watcher broke/)
  })
})

describe('remoteWatchRoute', () => {
  const AUTH = 'Bearer watcher'
  function routeWith(): {
    feed: ReturnType<typeof createConversationFeed>
    route: (request: Request) => Promise<Response | undefined>
  } {
    const feed = createConversationFeed()
    const route = remoteWatchRoute(feed, {
      path: '/control/watch',
      authorize: (req) => req.headers.get('authorization') === AUTH,
      heartbeatMs: 50,
    })
    return { feed, route }
  }
  const get = (path: string, headers: Record<string, string> = {}): Request =>
    new Request(`http://app.local${path}`, { headers: { authorization: AUTH, ...headers } })

  it('answers its own paths only, to an authorized watcher, and never to a write', async () => {
    const { route } = routeWith()
    expect(await route(get('/control/other'))).toBeUndefined()
    expect((await route(new Request('http://app.local/control/watch')))?.status).toBe(401)
    const post = await route(
      new Request('http://app.local/control/watch/events', {
        method: 'POST',
        headers: { authorization: AUTH },
        body: 'x',
      }),
    )
    expect(post?.status).toBe(405)
    expect((await route(get('/control/watch/approve')))?.status).toBe(404)
  })

  it('lists the entries kept as JSON, after a given sequence', async () => {
    const { feed, route } = routeWith()
    await feed.watchRunner<StreamEvent, Outcome>(async () => ({ ok: true }))('hi', () => undefined)
    const body = (await (await route(get('/control/watch/entries?after=1')))?.json()) as {
      entries: ConversationEntry[]
    }
    expect(body.entries.map((entry) => entry.kind)).toEqual(['turn_ended'])
  })

  it('streams the backlog, then each new entry, and resumes after Last-Event-ID', async () => {
    const { feed, route } = routeWith()
    const run = feed.watchRunner<StreamEvent, Outcome>(async (_m, emit) => {
      emit({ type: 'text_delta', content: 'pong' })
      return { ok: true }
    })
    await run('first', () => undefined)
    const response = await route(
      new Request('http://app.local/control/watch/events', {
        headers: { authorization: AUTH, 'last-event-id': '2' },
      }),
    )
    expect(response?.headers.get('content-type')).toMatch(/text\/event-stream/)
    const reader = (response?.body as ReadableStream<Uint8Array>).getReader()
    let text = ''
    const readUntil = async (needle: string): Promise<void> => {
      while (!text.includes(needle)) {
        const chunk = await reader.read()
        if (chunk.done) throw new Error(`the stream ended before ${needle}: ${text}`)
        text += new TextDecoder().decode(chunk.value)
      }
    }
    await readUntil('id: 3')
    expect(text).not.toContain('id: 1\n')
    expect(text).not.toContain('id: 2\n')
    await run('second', () => undefined)
    await readUntil('"message":"second"')
    await readUntil(': keep-alive')
    // The watcher leaves: the stream stops, and a later turn is not sent to it.
    await reader.cancel()
    await expect(run('third', () => undefined)).resolves.toEqual({ ok: true })
    expect((await reader.read()).done).toBe(true)
  })

  it('serves a page with no form or input, whose script runs only under its nonce', async () => {
    const { route } = routeWith()
    const response = await route(get('/control/watch'))
    const html = (await response?.text()) ?? ''
    const csp = response?.headers.get('content-security-policy') ?? ''
    const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1] ?? ''
    expect(nonce).not.toBe('')
    expect(html).toContain(`<script nonce="${nonce}">`)
    expect(html).toContain('new EventSource("/control/watch/events")')
    expect(html).not.toMatch(/<form|<input|<textarea|<button/)
    expect(csp).toContain("form-action 'none'")
  })
})
