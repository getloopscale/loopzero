import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'

import {
  attachControlSocket,
  type ControlSocketOptions,
  type SocketSessions,
} from './control-socket.js'

const open: Array<{ close(): Promise<void> }> = []
const servers: Server[] = []

async function start(options: Partial<ControlSocketOptions>): Promise<{ url: string }> {
  const server = createServer()
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  open.push(attachControlSocket(server, { authorize: () => true, ...options }))
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/control` }
}

afterEach(async () => {
  for (const h of open.splice(0)) await h.close()
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r))
})

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.once('open', () => resolve(ws))
    ws.once('error', reject)
  })
}

async function ask(ws: WebSocket, frame: unknown): Promise<Record<string, unknown>> {
  const answer = new Promise<Record<string, unknown>>((resolve) => {
    ws.once('message', (d) => resolve(JSON.parse(d.toString()) as Record<string, unknown>))
  })
  ws.send(JSON.stringify(frame))
  return answer
}

/** The app's shared sessions: a socket with its own turns must never reach them. */
function sharedSessions(ran: string[]): SocketSessions {
  return {
    run: async (session) => {
      ran.push(session)
      return { ok: true }
    },
    interrupt: () => 'no_turn',
    steer: async () => 'no_turn',
    cancelOwnedBy: () => undefined,
  }
}

describe('a socket verdict that brings its own turns', () => {
  it('runs every chat on that socket through its own turns, not the app runner', async () => {
    const appTurns: string[] = []
    const ownTurns: string[] = []
    const { url } = await start({
      runTurn: async (message) => {
        appTurns.push(message)
        return { ok: true }
      },
      authorize: () => ({
        owner: false,
        turns: async (message) => {
          ownTurns.push(message)
          return { ok: true }
        },
      }),
    })
    const ws = await connect(url)
    expect(await ask(ws, { type: 'chat', message: 'hi' })).toEqual({ type: 'done' })
    expect(ownTurns).toEqual(['hi'])
    expect(appTurns).toEqual([])
    ws.close()
  })

  it('refuses a frame naming a shared session on that socket', async () => {
    const ran: string[] = []
    const { url } = await start({
      sessions: sharedSessions(ran),
      authorize: () => ({ owner: false, turns: async () => ({ ok: true }) }),
    })
    const ws = await connect(url)
    expect(await ask(ws, { type: 'chat', message: 'hi', session: 'main' })).toEqual({
      type: 'error',
      code: 'forbidden',
    })
    expect(await ask(ws, { type: 'interrupt', session: 'main' })).toEqual({
      type: 'error',
      code: 'forbidden',
    })
    expect(await ask(ws, { type: 'steer', session: 'main', message: 'x' })).toEqual({
      type: 'error',
      code: 'forbidden',
    })
    expect(ran).toEqual([])
    ws.close()
  })

  it('ends a turn that throws as turn_failed', async () => {
    const { url } = await start({
      authorize: () => ({
        owner: false,
        turns: () => Promise.reject(new Error('sandbox unavailable')),
      }),
    })
    const ws = await connect(url)
    expect(await ask(ws, { type: 'chat', message: 'hi' })).toEqual({
      type: 'error',
      code: 'turn_failed',
    })
    ws.close()
  })
})

describe('a socket verdict with no turns', () => {
  it('refuses every chat on that socket, while the app still runs turns for others', async () => {
    const ran: string[] = []
    const { url } = await start({
      sessions: sharedSessions(ran),
      runTurn: async () => ({ ok: true }),
      authorize: () => ({ owner: false, turns: 'none' }),
    })
    const ws = await connect(url)
    expect(await ask(ws, { type: 'chat', message: 'hi' })).toEqual({
      type: 'error',
      code: 'forbidden',
    })
    expect(await ask(ws, { type: 'chat', message: 'hi', session: 'main' })).toEqual({
      type: 'error',
      code: 'forbidden',
    })
    expect(ran).toEqual([])
    ws.close()
  })
})
