import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startLoopClaw } from '../../src/composition.js'
import { capturingStream } from '../composition-fixtures.js'

/**
 * A picture sent in a chat reaches the model (OC-104): a person posts an image to the bot on a real
 * Mattermost server, the started app reads it through the real adapter, and a real model names what
 * is in it. The picture is one flat colour the text never names, so the answer can only come from
 * the pixels.
 *
 * Runs with LOOPCLAW_LIVE=1, the model settings, and the parity harness's Mattermost variables
 * (`LOOPCLAW_PARITY_MATTERMOST_BASE_URL`, `..._HUMAN_TOKEN`, `..._BOT_TOKEN`); without them it skips.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const P = 'LOOPCLAW_PARITY_MATTERMOST_'
const MATTERMOST = ['BASE_URL', 'HUMAN_TOKEN', 'BOT_TOKEN'].every((name) => (process.env[`${P}${name}`] ?? '').trim() !== '')

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function scratch(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/** A PNG chunk: length, type, data and the CRC of type and data. */
function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(body))
  return Buffer.concat([head, body, tail])
}

/** A `side` by `side` PNG filled with one RGB colour. */
function flatPng(side: number, [red, green, blue]: readonly [number, number, number]): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(side, 0)
  header.writeUInt32BE(side, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 3, Buffer.from([red, green, blue]))])
  const pixels = Buffer.concat(Array.from({ length: side }, () => row))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

describe.skipIf(!LIVE || !MATTERMOST)('a picture sent on Mattermost', () => {
  it('a real model names the colour of a picture a person posted, for OC-104', { timeout: 240_000 }, async () => {
    const env = process.env as Record<string, string>
    const base = env[`${P}BASE_URL`]!.replace(/\/$/, '')
    const api = async <T>(token: string, path: string, init: RequestInit = {}): Promise<T> => {
      const response = await fetch(`${base}/api/v4${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string> | undefined) },
      })
      if (!response.ok) throw new Error(`Mattermost answered ${response.status} for ${init.method ?? 'GET'} ${path}`)
      return (await response.json()) as T
    }
    const human = env[`${P}HUMAN_TOKEN`]!
    const bot = env[`${P}BOT_TOKEN`]!
    const humanId = (await api<{ id: string }>(human, '/users/me')).id
    const botId = (await api<{ id: string }>(bot, '/users/me')).id
    const direct = await api<{ id: string }>(human, '/channels/direct', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([humanId, botId]),
    })

    const model = env.LOOPCLAW_MODEL
    if (model === undefined || model.trim() === '') throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
    const keys = Object.fromEntries(
      ['LOOPZERO_API_KEY', 'OPENROUTER_API_KEY'].flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])),
    )
    const output = capturingStream()
    const app = await startLoopClaw({
      cwd: scratch('loopclaw-live-image-cwd-'),
      env: {
        LOOPCLAW_MODEL: model,
        ...keys,
        LOOPCLAW_MATTERMOST_BASE_URL: base,
        LOOPCLAW_MATTERMOST_ACCESS_TOKEN: bot,
        LOOPCLAW_OWNERS: `mattermost:${humanId}`,
        LOOPCLAW_DM_POLICY: 'allowlist',
        LOOPCLAW_PORT: '0',
        LOOPCLAW_WORKSPACE: scratch('loopclaw-live-image-ws-'),
        LOOPCLAW_STATE_DIR: scratch('loopclaw-live-image-state-'),
      },
      agentFactory: () => {
        throw new Error('no /control turn runs in this test')
      },
      signals: new EventEmitter(),
      exit: vi.fn(),
      streams: [output],
    })
    cleanups.push(async () => {
      await app.loop.stopAll()
      await app.sessions.disposeAll()
      await app.close()
    })
    await app.loop.ready

    const form = new FormData()
    form.append('channel_id', direct.id)
    form.append('files', new File([new Uint8Array(flatPng(64, [0, 0, 255]))], 'swatch.png', { type: 'image/png' }))
    const upload = await api<{ file_infos: { id: string }[] }>(human, '/files', { method: 'POST', body: form })
    const question = await api<{ id: string; create_at: number }>(human, '/posts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        channel_id: direct.id,
        message: 'What single colour fills the attached picture? Answer with the colour name only.',
        file_ids: [upload.file_infos[0]!.id],
      }),
    })

    // A condition wait with a deadline: the channel is read until the bot's post is in it.
    let answer = ''
    const deadline = Date.now() + 180_000
    while (answer === '') {
      if (Date.now() > deadline) throw new Error(`no reply to the picture within 180 s; the app wrote: ${output.text().slice(-600)}`)
      const page = await api<{ posts: Record<string, { user_id: string; message: string; create_at: number }> }>(
        human,
        `/channels/${direct.id}/posts?since=${question.create_at}`,
      )
      answer = Object.values(page.posts).find((post) => post.user_id === botId)?.message ?? ''
      if (answer === '') await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    expect(answer.toLowerCase()).toContain('blue')
    expect(answer.toLowerCase()).not.toContain('could not be read')
  })
})
