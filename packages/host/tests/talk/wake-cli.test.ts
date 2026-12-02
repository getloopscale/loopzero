import { describe, expect, it } from 'vitest'

import { TalkError } from '../../src/talk/talk-error.js'
import { runWakeCli, type WakeCliIo } from '../../src/talk/wake-cli.js'

function io(overrides: Partial<WakeCliIo> = {}) {
  const out: string[] = []
  const err: string[] = []
  const calls: Array<[string, string | undefined]> = []
  const value: WakeCliIo = {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    buildEngine: async ({ outDir }) => {
      calls.push(['build', outDir])
      return outDir ?? '/default/engine'
    },
    fetchModel: async ({ dir }) => {
      calls.push(['fetch', dir])
      return dir ?? '/default/model'
    },
    ...overrides,
  }
  return { value, out, err, calls }
}

describe('loopzero-talk-wake', () => {
  it('builds the engine into --out and prints where it went', async () => {
    const { value, out, calls } = io()
    expect(await runWakeCli(['build-engine', '--out', '/tmp/engine'], value)).toBe(0)
    expect(calls).toEqual([['build', '/tmp/engine']])
    expect(out.join('')).toContain('/tmp/engine')
  })

  it('fetches the model into the default directory without --dir', async () => {
    const { value, out, calls } = io()
    expect(await runWakeCli(['fetch-model'], value)).toBe(0)
    expect(calls).toEqual([['fetch', undefined]])
    expect(out.join('')).toContain('/default/model')
  })

  it('prints the usage and exits 2 on an unknown command or a flag without its value', async () => {
    const unknown = io()
    expect(await runWakeCli(['install'], unknown.value)).toBe(2)
    expect(unknown.err.join('')).toContain('usage: loopzero-talk-wake')
    const dangling = io()
    expect(await runWakeCli(['build-engine', '--out'], dangling.value)).toBe(2)
    expect(dangling.calls).toEqual([])
  })

  it('prints a talk failure with its code and exits 1', async () => {
    const { value, err } = io({
      fetchModel: async () => {
        throw new TalkError('wake_fetch_failed', 'downloading the model answered HTTP 503')
      },
    })
    expect(await runWakeCli(['fetch-model'], value)).toBe(1)
    expect(err.join('')).toBe(
      'loopzero-talk-wake: wake_fetch_failed: downloading the model answered HTTP 503\n',
    )
  })
})
