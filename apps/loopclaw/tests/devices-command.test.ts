/** OC-91: the owner issues a setup code and approves or revokes a device with `loopclaw devices`, against a running control plane. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'

import { COMMAND_NAMES, runCli } from '../src/cli.js'
import { openDevicePairing } from '../src/control-plane/control-wiring.js'
import { serveHandler } from '../src/control-plane/http-dispatch.js'
import { type ControlPlaneHandle, listenControlPlane } from '../src/control-plane/listener.js'
import { harness } from './support/cli-harness.js'

const OWNER_TOKEN = 'owner-token-for-the-devices-command-tests-1'
const DEVICE_TOKEN = 'device-token-for-the-devices-command-tests-'

let handle: ControlPlaneHandle | undefined
let dir = ''

afterEach(async () => {
  await handle?.close()
  handle = undefined
  if (dir !== '') rmSync(dir, { recursive: true, force: true })
})

async function start(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), 'loopclaw-devices-command-'))
  const devices = openDevicePairing({ dir })
  const notFound = (): Promise<Response> => Promise.resolve(new Response(null, { status: 404 }))
  handle = await listenControlPlane({
    handler: serveHandler(notFound, undefined, devices),
    port: 0,
    host: '127.0.0.1',
    control: { token: OWNER_TOKEN, runTurn: () => Promise.resolve({ ok: true }), devices },
    stderr: () => undefined,
  })
}

/** One `loopclaw devices ...` run against the started control plane: exit code and both streams. */
async function devices(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const h = harness()
  const env = {
    ...h.io.env,
    LOOPCLAW_CONTROL_TOKEN: OWNER_TOKEN,
    LOOPCLAW_PORT: String(handle!.address().port),
  }
  const code = await runCli(['devices', ...args], { ...h.io, env })
  return { code, out: h.stdout(), err: h.stderr() }
}

/** Whether `token` opens the control socket. */
function opens(token: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${handle!.address().port}/control`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    socket.once('open', () => {
      socket.close()
      resolve(true)
    })
    socket.once('unexpected-response', () => resolve(false))
    socket.on('error', () => undefined)
  })
}

describe('loopclaw devices', () => {
  it('is a command', () => {
    expect(COMMAND_NAMES).toContain('devices')
  })

  it('issues a code, lists the device that redeemed it, approves it and revokes it', async () => {
    await start()
    const issued = await devices('code')
    expect(issued.code).toBe(0)
    const code = issued.out.trim()
    expect(code).not.toBe('')

    const pairing = await fetch(`http://127.0.0.1:${handle!.address().port}/control/pair`, {
      method: 'POST',
      body: JSON.stringify({ code, name: 'laptop', token: DEVICE_TOKEN }),
    })
    const { id } = (await pairing.json()) as { id: string }
    expect(await opens(DEVICE_TOKEN)).toBe(false)

    expect((await devices('pending')).out).toBe(`${id}  laptop\n`)
    expect(await devices('approve', id)).toEqual({
      code: 0,
      out: `Approved ${id} (laptop)\n`,
      err: '',
    })
    expect(await opens(DEVICE_TOKEN)).toBe(true)
    expect((await devices('pending')).out).toBe('no device is waiting for approval\n')

    expect(await devices('revoke', id)).toEqual({ code: 0, out: `Revoked ${id}\n`, err: '' })
    expect(await opens(DEVICE_TOKEN)).toBe(false)
  })

  it('exits 1 naming the refusal for an id nobody requested', async () => {
    await start()
    const refused = await devices('approve', 'no-such-device')
    expect(refused.code).toBe(1)
    expect(refused.out).toBe('')
    expect(refused.err).toMatch(/^loopclaw: the instance refused to approve no-such-device/)
  })

  it('exits 1 when the token is wrong, without printing it, and 2 on a bad argument list', async () => {
    await start()
    const h = harness()
    const wrong = 'a-token-the-instance-does-not-know-000000000'
    const code = await runCli(['devices', 'code'], {
      ...h.io,
      env: {
        ...h.io.env,
        LOOPCLAW_CONTROL_TOKEN: wrong,
        LOOPCLAW_PORT: String(handle!.address().port),
      },
    })
    expect(code).toBe(1)
    expect(h.stderr()).toMatch(/^loopclaw: /)
    expect(h.stderr()).not.toContain(wrong)
    expect((await devices('approve')).code).toBe(2)
    expect((await devices('forget', 'x')).code).toBe(2)
  })
})
