import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { type ChatPaths, chatProcesses } from './support/chat-process.js'
import { liveModelEnv, requireLiveModel, requireLiveModelKey, skipKeyCheck } from './support/live-model.js'

/**
 * OC-64, the image part, against a real model and a real image provider: an owner asks for a
 * picture in a direct message, the model calls `image_generate`, the provider returns an image,
 * the file lands in the workspace and the reply to the chat carries it as an attachment. The chat
 * platform is a stand-in that takes attachments the way the Telegram adapter does. Runs only with
 * LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key; LOOPCLAW_IMAGE_MODEL names the image model, and
 * defaults to the one this was first run on.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const IMAGE_MODEL = process.env.LOOPCLAW_IMAGE_MODEL ?? 'openrouter/google/gemini-2.5-flash-image'
const KEY_SKIP = skipKeyCheck('image-generation.live.test.ts', `the image model ${IMAGE_MODEL} runs on a key`)
/** The first bytes of a PNG, a JPEG and a WebP (RIFF) file, in hex. */
const IMAGE_HEADS = ['89504e470d0a1a0a', 'ffd8ff', '52494646']
const processes = chatProcesses('image')
afterAll(() => processes.cleanup())

describe.skipIf(!LIVE || KEY_SKIP)('image generation against a real model and provider (OC-64)', () => {
  it('a picture an owner asks for is drawn, saved in the workspace and carried by the reply', { timeout: 300_000, retry: 2 }, async () => {
    requireLiveModel()
    requireLiveModelKey(`the image model ${IMAGE_MODEL} runs on a key`)
    let paths: ChatPaths | undefined
    const carriedFile = (): string => join(paths!.state, 'carried.json')
    await processes.chat({
      sender: 'live-image',
      texts: ['Draw a plain red circle on a white background. Use your image tool, then tell me it is done.'],
      // The image model's key, also when the chat model runs on a subscription login.
      env: { LOOPCLAW_IMAGE_MODEL: IMAGE_MODEL, ...liveModelEnv({ ...process.env, LOOPCLAW_MODEL: IMAGE_MODEL }) },
      prepare: (made) => {
        paths = made
      },
      envFor: (made) => ({ LOOPCLAW_LIVE_ATTACHMENTS_FILE: join(made.state, 'carried.json') }),
    })
    const saved = readdirSync(join(paths!.workspace, 'images'))
    expect(saved).toHaveLength(1)
    const bytes = statSync(join(paths!.workspace, 'images', saved[0]!)).size
    expect(bytes).toBeGreaterThan(1_000)

    const carried = (JSON.parse(readFileSync(carriedFile(), 'utf8')) as { kind: string; mediaType: string; bytes: number; head: string }[][]).flat()
    expect(carried).toHaveLength(1)
    expect(carried[0]).toMatchObject({ kind: 'image', bytes })
    expect(carried[0]!.mediaType).toMatch(/^image\/(png|jpeg|webp)$/)
    expect(IMAGE_HEADS.some((head) => carried[0]!.head.startsWith(head))).toBe(true)
  })
})
