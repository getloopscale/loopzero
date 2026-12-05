import { spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as matrix from 'matrix-js-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { composeLoopClaw } from '../../src/composition.js'
import { assistant, FakeAgent, finished, waitFor } from '../fakes.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * OC-8 end to end: `LOOPCLAW_MATRIX_ENCRYPTION=on` against a real homeserver. A throwaway Synapse
 * runs in Docker on loopback; the test registers a bot and a person with the shared-secret admin
 * API. The person is a matrix-js-sdk client with its Rust crypto, which opens an encrypted direct
 * room with the bot and sends a message; LoopClaw's Matrix adapter (the published one, with its
 * on-disk crypto store) decrypts it, the agent sees the plain text, and the reply comes back
 * encrypted and decrypts on the person's side. The agent is a stand-in with a fixed answer, so the
 * check is about the channel. Runs only with LOOPCLAW_LIVE_MATRIX=1; `LOOPCLAW_LIVE_SYNAPSE_IMAGE`
 * picks the image.
 */
const LIVE = process.env.LOOPCLAW_LIVE_MATRIX === '1'
const IMAGE = process.env.LOOPCLAW_LIVE_SYNAPSE_IMAGE ?? 'matrixdotorg/synapse:v1.166.0'
const SERVER_START_MS = 180_000

interface Synapse {
  readonly url: string
  readonly secret: string
  remove(): void
}

function run(command: string, args: readonly string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

async function startSynapse(): Promise<Synapse> {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-live-synapse-'))
  const owner = ['-e', `UID=${String(process.getuid?.() ?? 991)}`, '-e', `GID=${String(process.getgid?.() ?? 991)}`]
  run('docker', ['run', '--rm', ...owner, '-e', 'SYNAPSE_SERVER_NAME=localhost', '-e', 'SYNAPSE_REPORT_STATS=no', '-v', `${dir}:/data`, IMAGE, 'generate'])
  const secret = /registration_shared_secret: "?([^"\n]+)"?/.exec(readFileSync(join(dir, 'homeserver.yaml'), 'utf8'))?.[1]
  if (secret === undefined) throw new Error('the generated homeserver.yaml has no registration_shared_secret')
  const id = run('docker', ['run', '-d', '--rm', '--label', 'loopclaw.live-synapse=1', ...owner, '-p', '127.0.0.1::8008', '-v', `${dir}:/data`, IMAGE])
  const remove = (): void => {
    spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' })
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    const port = run('docker', ['port', id, '8008']).split('\n')[0]?.split(':').pop() ?? ''
    const url = `http://127.0.0.1:${port}`
    const deadline = Date.now() + SERVER_START_MS
    while (Date.now() < deadline) {
      if (await fetch(`${url}/health`).then((r) => r.ok, () => false)) return { url, secret, remove }
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    throw new Error(`Synapse did not answer on ${url} within ${String(SERVER_START_MS)} ms`)
  } catch (error) {
    remove()
    throw error
  }
}

interface Account {
  readonly userId: string
  readonly accessToken: string
  readonly deviceId: string
}

/** A user made with Synapse's shared-secret registration (`/_synapse/admin/v1/register`). */
async function register(server: Synapse, username: string): Promise<Account> {
  const endpoint = `${server.url}/_synapse/admin/v1/register`
  const { nonce } = (await (await fetch(endpoint)).json()) as { nonce: string }
  const password = randomBytes(12).toString('hex')
  const mac = createHmac('sha1', server.secret).update(`${nonce}\0${username}\0${password}\0notadmin`).digest('hex')
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nonce, username, password, admin: false, mac }),
  })
  if (!response.ok) throw new Error(`registering ${username} answered ${String(response.status)}`)
  const body = (await response.json()) as { user_id: string; access_token: string; device_id: string }
  return { userId: body.user_id, accessToken: body.access_token, deviceId: body.device_id }
}

describe.skipIf(!LIVE)('Matrix end-to-end encryption through LoopClaw and a real Synapse (OC-8)', () => {
  let server: Synapse | undefined
  beforeAll(async () => {
    server = await startSynapse()
  }, SERVER_START_MS + 60_000)
  afterAll(() => server?.remove())

  it('decrypts a direct message for the agent and sends the reply encrypted', { timeout: 180_000 }, async () => {
    const bot = await register(server!, `bot${randomBytes(3).toString('hex')}`)
    const person = await register(server!, `person${randomBytes(3).toString('hex')}`)
    const question = `ping ${randomBytes(4).toString('hex')}`
    const answer = `pong ${randomBytes(4).toString('hex')}`

    const workspace = makeHostToolsWorkspace()
    const state = mkdtempSync(join(tmpdir(), 'loopclaw-live-matrix-state-'))
    const agent = new FakeAgent({ frames: [assistant(answer), finished()] })
    const app = composeLoopClaw({
      env: {
        LOOPCLAW_MODEL: 'offline-model',
        OPENROUTER_API_KEY: 'offline-key',
        LOOPCLAW_WORKSPACE: workspace.path,
        LOOPCLAW_STATE_DIR: state,
        LOOPCLAW_OWNERS: `matrix:${person.userId}`,
        LOOPCLAW_DM_POLICY: 'allowlist',
        LOOPCLAW_MATRIX_HOMESERVER_URL: server!.url,
        LOOPCLAW_MATRIX_ACCESS_TOKEN: bot.accessToken,
        LOOPCLAW_MATRIX_USER_ID: bot.userId,
        LOOPCLAW_MATRIX_ENCRYPTION: 'on',
        LOOPCLAW_MATRIX_ENCRYPTION_PASSWORD: randomBytes(12).toString('hex'),
      },
      agentFactory: () => {
        throw new Error('no /control agent in this check')
      },
      getOrCreate: async () => Object.assign(agent, { dispose: async () => undefined }),
      write: () => undefined,
    })
    const client = matrix.createClient({ baseUrl: server!.url, userId: person.userId, accessToken: person.accessToken, deviceId: person.deviceId })
    try {
      await app.loop.ready
      await client.initRustCrypto({ useIndexedDB: false })
      const synced = new Promise<void>((resolve) => {
        client.once(matrix.ClientEvent.Sync, (state) => {
          if (state === 'PREPARED') resolve()
        })
      })
      await client.startClient({ initialSyncLimit: 10 })
      await synced

      const { room_id: roomId } = await client.createRoom({
        is_direct: true,
        invite: [bot.userId],
        preset: matrix.Preset.TrustedPrivateChat,
        initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
      })
      // LoopClaw's bot accepts no invite by itself; it joins by API, as the parity harness does.
      const joined = await fetch(`${server!.url}/_matrix/client/v3/join/${encodeURIComponent(roomId)}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${bot.accessToken}`, 'content-type': 'application/json' },
        body: '{}',
      })
      expect(joined.status).toBe(200)
      await waitFor(() => client.getRoom(roomId)?.getMember(bot.userId)?.membership === 'join', 30_000, 'the bot in the room')
      expect(client.getRoom(roomId)?.hasEncryptionStateEvent()).toBe(true)

      await client.sendTextMessage(roomId, question)
      await waitFor(() => agent.sent.length > 0, 60_000, 'the decrypted message at the agent')
      expect(agent.sent).toEqual([question])

      const fromBot = (): matrix.MatrixEvent | undefined =>
        client.getRoom(roomId)?.getLiveTimeline().getEvents().find((event) => event.getSender() === bot.userId && event.getType() === 'm.room.message')
      await waitFor(() => fromBot() !== undefined, 60_000, 'the reply in the room')
      const reply = fromBot()!
      expect(reply.isEncrypted()).toBe(true)
      expect(reply.getWireType()).toBe('m.room.encrypted')
      expect(reply.getContent().body).toContain(answer)
    } finally {
      client.stopClient()
      await app.loop.stopAll()
      await app.sessions.disposeAll()
      workspace.remove()
      rmSync(state, { recursive: true, force: true })
    }
  })
})
