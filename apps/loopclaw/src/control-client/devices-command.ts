import WebSocket from 'ws'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { readControlClientSettings } from './settings.js'

interface DevicesIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: { write: (text: string) => unknown }
}

/** How long the instance has to answer one frame. */
const ANSWER_TIMEOUT_MS = 10_000

type Answer = Readonly<Record<string, unknown>>

/** One device frame on the owner's `/control` socket, and the instance's answer. No message carries the token. */
function ask(
  url: string,
  token: string,
  frame: Readonly<Record<string, unknown>>,
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } })
    const fail = (reason: string): void => {
      clearTimeout(timer)
      socket.terminate()
      reject(new LoopClawConfigError(reason))
    }
    const timer = setTimeout(
      () => fail(`the instance at ${url} did not answer in ${ANSWER_TIMEOUT_MS / 1000} s`),
      ANSWER_TIMEOUT_MS,
    )
    socket.once('open', () => socket.send(JSON.stringify(frame)))
    socket.once('message', (raw: WebSocket.RawData) => {
      clearTimeout(timer)
      socket.close()
      resolve(JSON.parse(String(raw)) as Answer)
    })
    socket.once('unexpected-response', (_request, response) =>
      fail(
        `the instance at ${url} refused the connection (HTTP ${response.statusCode ?? 0}): check LOOPCLAW_CONTROL_TOKEN`,
      ),
    )
    socket.once('error', (error) => fail(`cannot reach the instance at ${url}: ${error.message}`))
  })
}

/** The instance's own word for why it refused, when it gave one. */
function refusal(answer: Answer): string {
  const reason =
    typeof answer.reason === 'string'
      ? answer.reason
      : typeof answer.code === 'string'
        ? answer.code
        : 'no reason given'
  return reason.replaceAll('_', ' ')
}

/**
 * `devices code | pending | approve <id> | revoke <id>` (OC-91): the owner's side of device
 * pairing, on the running instance's `/control` socket. `code` prints a one-time setup code to
 * hand to `loopclaw worker pair`; the device that redeems it waits until `approve`.
 */
export async function devicesCommand(args: readonly string[], io: DevicesIo): Promise<number> {
  const [verb, id, ...extra] = args
  const needsId = verb === 'approve' || verb === 'revoke'
  const known = verb === 'code' || verb === 'pending' || needsId
  if (
    !known ||
    extra.length > 0 ||
    (needsId ? id === undefined || id.startsWith('-') : id !== undefined)
  )
    throw new UsageError('loopclaw devices: expected code, pending, approve <id> or revoke <id>')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const { url, token } = readControlClientSettings(env)
  if (verb === 'code') {
    const answer = await ask(url, token, { type: 'pair_code' })
    if (typeof answer.code !== 'string' || answer.type !== 'pair_code')
      throw new LoopClawConfigError(`the instance issued no setup code: ${refusal(answer)}`)
    io.stdout.write(`${answer.code}\n`)
    return 0
  }
  if (verb === 'pending') {
    const answer = await ask(url, token, { type: 'pending_devices' })
    if (!Array.isArray(answer.devices))
      throw new LoopClawConfigError(`the instance listed no devices: ${refusal(answer)}`)
    const waiting = answer.devices as ReadonlyArray<{ id: string; name: string; city?: string }>
    io.stdout.write(
      waiting.length === 0
        ? 'no device is waiting for approval\n'
        : waiting
            .map(
              (device) =>
                `${device.id}  ${device.name}${device.city === undefined ? '' : `  ${device.city}`}\n`,
            )
            .join(''),
    )
    return 0
  }
  const answer = await ask(url, token, {
    type: verb === 'approve' ? 'approve_device' : 'revoke_device',
    id,
  })
  if (answer.type === 'device_approved') {
    io.stdout.write(`Approved ${String(id)} (${String(answer.name)})\n`)
    return 0
  }
  if (answer.type === 'device_revoked') {
    io.stdout.write(`Revoked ${String(id)}\n`)
    return 0
  }
  throw new LoopClawConfigError(
    `the instance refused to ${String(verb)} ${String(id)}: ${refusal(answer)}`,
  )
}
