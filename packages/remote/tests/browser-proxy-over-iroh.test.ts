import { request as httpRequest } from 'node:http'
import type { Socket } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { RemoteStateError } from '../src/errors.js'
import { openRemoteBrowserProxy, type RemoteBrowserProxy } from '../src/join/index.js'
import {
  admitMember,
  type Cleanups,
  clientTransport,
  type IrohInstance,
  startIrohInstance,
} from './support/iroh-instance.js'

const cleanups: Cleanups = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** An instance whose app reports what reached it, streams `/stream` in two chunks, and echoes upgrades. */
async function instanceWithApp(): Promise<IrohInstance> {
  const instance = await startIrohInstance(cleanups, {
    handler: (request, response) => {
      if (request.url === '/stream') {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('data: first\n\n')
        setTimeout(() => response.end('data: second\n\n'), 300)
        return
      }
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          method: request.method,
          url: request.url,
          peer: request.socket.remoteAddress,
          authorization: request.headers.authorization ?? null,
          cookie: request.headers.cookie ?? null,
        }),
      )
    },
  })
  instance.http.on('upgrade', (request, socket: Socket) => {
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: echo\r\nConnection: Upgrade\r\nX-Authorization: ${request.headers.authorization ?? ''}\r\n\r\n`,
    )
    socket.pipe(socket)
  })
  return instance
}

async function proxyFor(
  instance: IrohInstance,
): Promise<{ proxy: RemoteBrowserProxy; memberId: string }> {
  const member = await admitMember(cleanups, instance)
  const proxy = await openRemoteBrowserProxy({
    dir: member.dir,
    transport: clientTransport,
    startPath: '/watch',
  })
  cleanups.push(() => proxy.close())
  return { proxy, memberId: member.target.member_id }
}

/** Open the launch link the way a browser does, and return the session cookie it set. */
async function launch(proxy: RemoteBrowserProxy): Promise<string> {
  const response = await fetch(proxy.launchUrl, { redirect: 'manual' })
  expect(response.status).toBe(303)
  expect(response.headers.get('location')).toBe('/watch')
  const cookie = response.headers.get('set-cookie') ?? ''
  expect(cookie).toMatch(/HttpOnly/)
  expect(cookie).toMatch(/SameSite=Strict/)
  return cookie.split(';')[0] ?? ''
}

describe('openRemoteBrowserProxy', () => {
  it('carries a launched browser to the instance as the member, with the credential it never sees', async () => {
    const instance = await instanceWithApp()
    const { proxy, memberId } = await proxyFor(instance)
    const cookie = await launch(proxy)

    const seen = (await (
      await fetch(`${proxy.origin}/watch?x=1`, { headers: { cookie: `${cookie}; theme=dark` } })
    ).json()) as Record<string, unknown>

    expect(seen).toEqual({
      method: 'GET',
      url: '/watch?x=1',
      peer: `remote:${memberId}`,
      authorization: `Bearer credential-for-${memberId}`,
      cookie: 'theme=dark',
    })
  }, 60_000)

  it('opens the launch link once only', async () => {
    const instance = await instanceWithApp()
    const { proxy } = await proxyFor(instance)
    await launch(proxy)
    expect((await fetch(proxy.launchUrl, { redirect: 'manual' })).status).toBe(403)
    expect(
      (await fetch(proxy.launchUrl.replace(/k=[^&]+/, 'k=guess'), { redirect: 'manual' })).status,
    ).toBe(403)
  }, 60_000)

  it('refuses a request without the session cookie, under another Host, or a cross-origin write', async () => {
    const instance = await instanceWithApp()
    const { proxy } = await proxyFor(instance)
    const cookie = await launch(proxy)
    const before = instance.seen.length

    expect((await fetch(`${proxy.origin}/watch`)).status).toBe(401)
    const rebound = await new Promise<number>((resolve, reject) => {
      const url = new URL(proxy.origin)
      httpRequest(
        {
          host: url.hostname,
          port: url.port,
          path: '/watch',
          headers: { host: 'evil.example:80', cookie },
        },
        (response) => {
          response.resume()
          resolve(response.statusCode ?? 0)
        },
      )
        .on('error', reject)
        .end()
    })
    expect(rebound).toBe(421)
    const crossSite = await fetch(`${proxy.origin}/anything`, {
      method: 'POST',
      headers: { cookie, origin: 'https://evil.example' },
      body: '{}',
    })
    expect(crossSite.status).toBe(403)
    expect(instance.seen.length).toBe(before)
  }, 60_000)

  it('passes a same-origin write and streams a response as it arrives', async () => {
    const instance = await instanceWithApp()
    const { proxy } = await proxyFor(instance)
    const cookie = await launch(proxy)
    const posted = (await (
      await fetch(`${proxy.origin}/anything`, {
        method: 'POST',
        headers: { cookie, origin: proxy.origin },
        body: '{}',
      })
    ).json()) as Record<string, unknown>
    expect(posted.method).toBe('POST')

    const stream = await fetch(`${proxy.origin}/stream`, { headers: { cookie } })
    const reader = (stream.body as ReadableStream<Uint8Array>).getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe('data: first\n\n')
    let rest = ''
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read())
      rest += new TextDecoder().decode(chunk.value)
    expect(rest).toBe('data: second\n\n')
  }, 60_000)

  it('carries a WebSocket-style upgrade from its own origin with the credential added', async () => {
    const instance = await instanceWithApp()
    const { proxy, memberId } = await proxyFor(instance)
    const cookie = await launch(proxy)
    const url = new URL(proxy.origin)
    const upgrade = (
      origin: string,
    ): Promise<{ status: number; authorization?: string; echo?: string }> =>
      new Promise((resolve, reject) => {
        const req = httpRequest({
          host: url.hostname,
          port: url.port,
          path: '/control',
          headers: { connection: 'Upgrade', upgrade: 'echo', cookie, origin },
        })
        req.on('upgrade', (response, socket: Socket) => {
          socket.write('ping')
          socket.once('data', (data: Buffer) => {
            socket.destroy()
            resolve({
              status: response.statusCode ?? 0,
              authorization: String(response.headers['x-authorization']),
              echo: data.toString(),
            })
          })
        })
        req.on('response', (response) => {
          response.resume()
          resolve({ status: response.statusCode ?? 0 })
        })
        req.on('error', reject)
        req.end()
      })

    expect(await upgrade(proxy.origin)).toEqual({
      status: 101,
      authorization: `Bearer credential-for-${memberId}`,
      echo: 'ping',
    })
    expect((await upgrade('https://evil.example')).status).toBe(403)
  }, 60_000)

  it('refuses a start path that leaves the proxy origin', async () => {
    const instance = await instanceWithApp()
    const member = await admitMember(cleanups, instance)
    await expect(
      openRemoteBrowserProxy({
        dir: member.dir,
        transport: clientTransport,
        startPath: '//evil.example/',
      }),
    ).rejects.toBeInstanceOf(RemoteStateError)
  }, 60_000)
})
