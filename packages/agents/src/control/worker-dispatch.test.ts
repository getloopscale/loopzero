import { mkdtempSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'

import type { SdkMessage } from '../bridge/event-translator.js'

import { attachControlSocket, type SocketVerdict } from './control-socket.js'
import { createDevicePairing, type DevicePairing } from './device-pairing.js'
import { pairRoute } from './pair-route.js'
import { redeemPairing } from './redeem-pairing.js'
import { WorkerHostError, WorkerTurnError } from './worker-errors.js'
import type { WorkerTurnRequest } from './worker-frames.js'
import {
  connectWorkerHost,
  createSessionTurnRunner,
  type WorkerHost,
  type WorkerSessionAgent,
  type WorkerTurnRunner,
} from './worker-host.js'
import { createWorkerHub, type WorkerHub } from './worker-hub.js'
import { createWorkerTurnAgent } from './worker-turn-agent.js'

const OWNER_TOKEN = 'owner-token-0123456789-abcdefghijklmnop'
const servers: Server[] = []
const closers: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve))
})

async function requestOf(req: IncomingMessage, origin: string): Promise<Request> {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  return new Request(new URL(req.url ?? '/', origin), {
    method: req.method ?? 'GET',
    headers: { 'content-type': req.headers['content-type'] ?? '' },
    ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}),
  })
}

/** A gateway: `/control/pair` for the pairing, `/control` for owner and device sockets, and the worker hub. */
async function startGateway(): Promise<{ url: string; devices: DevicePairing; hub: WorkerHub }> {
  const devices = createDevicePairing({ dir: mkdtempSync(join(tmpdir(), 'worker-dispatch-')) })
  const hub = createWorkerHub()
  const pair = pairRoute(devices)
  let origin = ''
  const server = createServer((req, res) => {
    void (async () => {
      const response = await pair(await requestOf(req, origin))
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    })()
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  const socket = attachControlSocket(server, {
    // The port's own return type is `boolean | SocketVerdict`: refused, or accepted as owner or device.
    // eslint-disable-next-line sonarjs/function-return-type
    authorize: (authorization): boolean | SocketVerdict => {
      if (authorization === `Bearer ${OWNER_TOKEN}`) return { owner: true }
      const device = devices.deviceFor(authorization)
      return (
        device !== undefined && {
          owner: false,
          device,
          revoked: (close) => devices.onRevoke((id) => id === device.id && close()),
        }
      )
    },
    devices,
    workers: hub,
  })
  closers.push(() => socket.close())
  return { url: origin, devices, hub }
}

/** The real pairing flow: a setup code, redeemed by the device, approved by the owner. */
async function pairWorker(gateway: { url: string; devices: DevicePairing }, name: string) {
  const paired = await redeemPairing({ url: gateway.url, code: gateway.devices.issueCode(), name })
  const waiting = gateway.devices.pending().find((device) => device.name === name)
  if (waiting === undefined) throw new Error(`no pending request for ${name}`)
  const approval = await gateway.devices.approve(waiting.id)
  if (!approval.ok) throw new Error(`approval failed: ${approval.reason}`)
  return { ...paired, id: waiting.id }
}

async function startWorker(
  url: string,
  credential: string,
  runTurn: WorkerTurnRunner,
  models: readonly string[] = ['local/worker-model'],
): Promise<WorkerHost> {
  const host = await connectWorkerHost({
    url,
    authorization: `Bearer ${credential}`,
    models,
    runTurn,
  })
  closers.push(() => host.close())
  return host
}

const assistant = (text: string): SdkMessage => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text }] },
})

/** A runner that waits until its turn is stopped, and records why. */
function hangingRunner(): { runTurn: WorkerTurnRunner; stopped: Promise<string> } {
  let stop!: (why: string) => void
  const stopped = new Promise<string>((resolve) => {
    stop = resolve
  })
  return {
    stopped,
    runTurn: (_request, { signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          stop((signal.reason as Error).message)
          resolve({ status: 'cancelled' })
        })
      }),
  }
}

async function collect(run: { stream(): AsyncIterable<SdkMessage> }): Promise<SdkMessage[]> {
  const seen: SdkMessage[] = []
  for await (const message of run.stream()) seen.push(message)
  return seen
}

describe('worker turn dispatch over the control socket', () => {
  it('runs a turn on a worker paired through the real pairing flow and streams its messages back', async () => {
    const gateway = await startGateway()
    const paired = await pairWorker(gateway, 'gpu-box')
    const received: WorkerTurnRequest[] = []
    await startWorker(paired.url, paired.credential, async (request, { emit }) => {
      received.push(request)
      emit(assistant('hello from the worker'))
      return {
        status: 'finished',
        result: 'hello from the worker',
        usage: { inputTokens: 3, outputTokens: 4 },
      }
    })
    expect(gateway.hub.workers()).toEqual([
      {
        name: 'gpu-box',
        deviceId: paired.id,
        models: ['local/worker-model'],
        capacity: 1,
        running: 0,
      },
    ])

    const agent = createWorkerTurnAgent({
      hub: gateway.hub,
      worker: 'gpu-box',
      session: 'telegram-dm-1',
      tools: ['read'],
    })
    const run = await agent.send('say hello')
    expect(await collect(run)).toEqual([assistant('hello from the worker')])
    expect(await run.wait()).toEqual({
      status: 'finished',
      result: 'hello from the worker',
      usage: { inputTokens: 3, outputTokens: 4 },
    })
    // The worker got the session, the text, the tool list and a deadline: no gateway credential or endpoint.
    expect(received).toEqual([
      { session: 'telegram-dm-1', message: 'say hello', tools: ['read'], timeoutMs: 600_000 },
    ])
  })

  it('refuses a model the worker does not serve with model_unavailable, before anything reaches the worker', async () => {
    const gateway = await startGateway()
    const paired = await pairWorker(gateway, 'gpu-box')
    let calls = 0
    await startWorker(paired.url, paired.credential, () => {
      calls += 1
      return Promise.resolve({ status: 'finished' })
    })
    const agent = createWorkerTurnAgent({
      hub: gateway.hub,
      worker: 'gpu-box',
      session: 's',
      model: 'openai/gpt-x',
    })
    const refusal = await agent.send('hi').catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(WorkerTurnError)
    expect((refusal as WorkerTurnError).failureCode).toBe('model_unavailable')
    expect(calls).toBe(0)
  })

  it('the worker itself refuses a model it does not serve with model_unavailable', async () => {
    // A bare gateway that skips the hub's check and sends a turn for another model.
    const server = createServer()
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const wss = new WebSocketServer({ server })
    closers.push(() => new Promise((resolve) => wss.close(() => resolve())))
    const answer = new Promise<unknown>((resolve) => {
      wss.on('connection', (socket) => {
        socket.on('message', (data) => {
          const frame = JSON.parse(String(data)) as { type: string }
          if (frame.type === 'worker_hello') {
            socket.send(JSON.stringify({ type: 'worker_ready', device: 'gpu-box' }))
            socket.send(
              JSON.stringify({
                type: 'worker_turn',
                turn: 't1',
                session: 's',
                message: 'hi',
                model: 'openai/gpt-x',
                timeoutMs: 1_000,
              }),
            )
          } else {
            resolve(frame)
          }
        })
      })
    })
    let calls = 0
    await startWorker(
      `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/control`,
      'credential',
      () => {
        calls += 1
        return Promise.resolve({ status: 'finished' })
      },
    )
    expect(await answer).toEqual({
      type: 'worker_failed',
      turn: 't1',
      code: 'model_unavailable',
      reason: 'this worker serves local/worker-model, not openai/gpt-x',
    })
    expect(calls).toBe(0)
  })

  it('fails a turn past its deadline with timeout and stops the run on the worker', async () => {
    const gateway = await startGateway()
    const paired = await pairWorker(gateway, 'gpu-box')
    const hanging = hangingRunner()
    await startWorker(paired.url, paired.credential, hanging.runTurn)
    const agent = createWorkerTurnAgent({
      hub: gateway.hub,
      worker: 'gpu-box',
      session: 's',
      timeoutMs: 300,
    })
    const run = await agent.send('take your time')
    expect(await run.wait()).toMatchObject({ status: 'error', error: { code: 'timeout' } })
    expect(run.failure()?.failureCode).toBe('timeout')
    expect(await hanging.stopped).toMatch(/deadline|cancelled/)
  })

  it('cancels a turn when the caller aborts, and the worker run is stopped', async () => {
    const gateway = await startGateway()
    const paired = await pairWorker(gateway, 'gpu-box')
    const hanging = hangingRunner()
    await startWorker(paired.url, paired.credential, hanging.runTurn)
    const stop = new AbortController()
    const run = await createWorkerTurnAgent({
      hub: gateway.hub,
      worker: 'gpu-box',
      session: 's',
    }).send('go', { signal: stop.signal })
    stop.abort()
    expect(await run.wait()).toMatchObject({ status: 'cancelled', error: { code: 'cancelled' } })
    expect(await hanging.stopped).toBe('the gateway cancelled the turn')
  })

  it('fails a running turn with worker_disconnected when the worker goes away mid-turn', async () => {
    const gateway = await startGateway()
    const paired = await pairWorker(gateway, 'gpu-box')
    const hanging = hangingRunner()
    const host = await startWorker(paired.url, paired.credential, hanging.runTurn)
    const run = await createWorkerTurnAgent({
      hub: gateway.hub,
      worker: 'gpu-box',
      session: 's',
    }).send('go')
    await host.close()
    expect(await run.wait()).toMatchObject({
      status: 'error',
      error: { code: 'worker_disconnected' },
    })
    const offline = await createWorkerTurnAgent({
      hub: gateway.hub,
      worker: 'gpu-box',
      session: 's',
    })
      .send('again')
      .catch((error: unknown) => error)
    expect((offline as WorkerTurnError).failureCode).toBe('worker_offline')
  })

  it('fails a running turn with device_revoked when the owner revokes the worker, and refuses later turns', async () => {
    const gateway = await startGateway()
    const paired = await pairWorker(gateway, 'gpu-box')
    const hanging = hangingRunner()
    const host = await startWorker(paired.url, paired.credential, hanging.runTurn)
    const run = await createWorkerTurnAgent({
      hub: gateway.hub,
      worker: 'gpu-box',
      session: 's',
    }).send('go')
    expect(await gateway.devices.revokeDevice(paired.id)).toBe(true)
    expect(await run.wait()).toMatchObject({ status: 'error', error: { code: 'device_revoked' } })
    expect(await host.ended).toBe('revoked')
    expect(await hanging.stopped).toBe('the gateway connection ended')
    const later = await createWorkerTurnAgent({ hub: gateway.hub, worker: 'gpu-box', session: 's' })
      .send('again')
      .catch((error: unknown) => error)
    expect((later as WorkerTurnError).failureCode).toBe('device_revoked')
    // The revoked credential no longer opens the socket.
    const refused = await connectWorkerHost({
      url: paired.url,
      authorization: `Bearer ${paired.credential}`,
      models: ['m'],
      runTurn: hanging.runTurn,
    }).catch((error: unknown) => error)
    expect((refused as WorkerHostError).failureCode).toBe('unauthorized')
  })

  it('refuses a worker whose device is still waiting for approval with unauthorized', async () => {
    const gateway = await startGateway()
    const pending = await redeemPairing({
      url: gateway.url,
      code: gateway.devices.issueCode(),
      name: 'not-yet',
    })
    const refused = await connectWorkerHost({
      url: pending.url,
      authorization: `Bearer ${pending.credential}`,
      models: ['m'],
      runTurn: () => Promise.resolve({ status: 'finished' }),
    }).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(WorkerHostError)
    expect((refused as WorkerHostError).failureCode).toBe('unauthorized')
    expect(gateway.hub.workers()).toEqual([])
  })

  it('answers forbidden to worker frames from the owner socket, which belongs to no device', async () => {
    const gateway = await startGateway()
    const socket = new WebSocket(`${gateway.url.replace('http', 'ws')}/control`, {
      headers: { authorization: `Bearer ${OWNER_TOKEN}` },
    })
    closers.push(async () => {
      socket.close()
    })
    await new Promise((resolve) => socket.once('open', resolve))
    const answer = new Promise<unknown>((resolve) =>
      socket.once('message', (data) => resolve(JSON.parse(String(data)))),
    )
    socket.send(JSON.stringify({ type: 'worker_hello', protocol: 1, models: ['m'], capacity: 1 }))
    expect(await answer).toEqual({ type: 'error', code: 'forbidden' })
    expect(gateway.hub.workers()).toEqual([])
  })

  it('refuses a second turn beyond the worker capacity with worker_busy', async () => {
    const gateway = await startGateway()
    const paired = await pairWorker(gateway, 'gpu-box')
    await startWorker(paired.url, paired.credential, hangingRunner().runTurn)
    const agent = createWorkerTurnAgent({ hub: gateway.hub, worker: 'gpu-box', session: 's' })
    const first = await agent.send('one')
    const second = await agent.send('two').catch((error: unknown) => error)
    expect((second as WorkerTurnError).failureCode).toBe('worker_busy')
    await first.cancel()
  })

  it('refuses images in the message with unsupported_send', async () => {
    const agent = createWorkerTurnAgent({ hub: createWorkerHub(), worker: 'w', session: 's' })
    const refusal = await agent
      .send({ text: 'look', images: [{ data: 'aGk=', mediaType: 'image/png' }] } as never)
      .catch((error: unknown) => error)
    expect((refusal as WorkerTurnError).failureCode).toBe('unsupported_send')
  })
})

describe('createSessionTurnRunner', () => {
  /** A fake of the published `WorkerSessionAgent`: one reply per send, recording each send's options. */
  function fakeAgent(sends: unknown[]): WorkerSessionAgent & { disposed: boolean } {
    const agent = {
      disposed: false,
      send: (message: unknown, options?: unknown) => {
        sends.push({ message, options })
        return Promise.resolve({
          stream: async function* () {
            yield {
              type: 'assistant',
              message: { content: [{ type: 'text', text: `echo ${String(message)}` }] },
            }
          },
          wait: () => Promise.resolve({ status: 'finished', result: `echo ${String(message)}` }),
        })
      },
      dispose: () => {
        agent.disposed = true
        return Promise.resolve()
      },
    }
    return agent
  }

  it('keeps one agent per session and passes the tools as activeTools and the model', async () => {
    const sends: unknown[] = []
    const opened: string[] = []
    const agents: Array<ReturnType<typeof fakeAgent>> = []
    const runner = createSessionTurnRunner({
      open: (session) => {
        opened.push(session)
        const agent = fakeAgent(sends)
        agents.push(agent)
        return Promise.resolve(agent)
      },
      maxSessions: 1,
    })
    const signal = new AbortController().signal
    const emitted: SdkMessage[] = []
    const emit = (message: SdkMessage): void => {
      emitted.push(message)
    }
    expect(
      await runner.runTurn(
        { session: 'a', message: 'one', tools: ['read'], model: 'local/m', timeoutMs: 1_000 },
        { emit, signal },
      ),
    ).toEqual({ status: 'finished', result: 'echo one' })
    await runner.runTurn({ session: 'a', message: 'two', timeoutMs: 1_000 }, { emit, signal })
    expect(opened).toEqual(['a'])
    expect(sends).toEqual([
      { message: 'one', options: { signal, model: 'local/m', activeTools: ['read'] } },
      { message: 'two', options: { signal } },
    ])
    expect(emitted).toHaveLength(2)
    // A second session beyond maxSessions closes the least recently used one.
    await runner.runTurn({ session: 'b', message: 'three', timeoutMs: 1_000 }, { emit, signal })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(agents[0]?.disposed).toBe(true)
    await runner.dispose()
    expect(agents[1]?.disposed).toBe(true)
  })
})
