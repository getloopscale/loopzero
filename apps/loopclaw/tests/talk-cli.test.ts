import { describe, expect, it } from 'vitest'

import type { FetchWakeModelOptions } from 'loopzero-host/talk'

import { UsageError } from '../src/cli-args.js'
import { talkCommand } from '../src/voice/talk-cli.js'

function io(env: Record<string, string | undefined> = {}) {
  const out: string[] = []
  return {
    value: { env, stdout: { write: (text: string) => out.push(text) } },
    out,
  }
}

describe('loopclaw talk fetch-wake-model', () => {
  it('fetches into LOOPCLAW_TALK_WAKE_MODEL_DIR and prints where the model went', async () => {
    const calls: FetchWakeModelOptions[] = []
    const { value, out } = io({ LOOPCLAW_TALK_WAKE_MODEL_DIR: '/srv/wake-model' })
    const code = await talkCommand(['fetch-wake-model'], value, async (options) => {
      calls.push(options)
      return options.dir ?? 'default'
    })
    expect(code).toBe(0)
    expect(calls).toEqual([{ dir: '/srv/wake-model' }])
    expect(out.join('')).toContain('/srv/wake-model')
  })

  it("uses the framework's default directory without the variable", async () => {
    const calls: FetchWakeModelOptions[] = []
    await talkCommand(['fetch-wake-model'], io().value, async (options) => {
      calls.push(options)
      return '/home/someone/.loopzero/talk-wake/models/x'
    })
    expect(calls).toEqual([{}])
  })

  it('refuses any other verb', async () => {
    await expect(talkCommand(['build'], io().value, async () => '')).rejects.toBeInstanceOf(UsageError)
  })
})
