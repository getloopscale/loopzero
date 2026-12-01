/** OC-154: `loopclaw infer` prints one versioned JSON envelope and exits 0, 1 or 2, without a provider call where none is needed. */
import { describe, expect, it } from 'vitest'

import { COMMAND_NAMES, runCli } from '../src/cli.js'
import { harness } from './support/cli-harness.js'

async function infer(env: Record<string, string>, ...args: string[]) {
  const h = harness()
  const code = await runCli(['infer', ...args], { ...h.io, env: { ...h.io.env, ...env } })
  return { code, envelope: JSON.parse(h.stdout()) as Record<string, unknown> }
}

describe('loopclaw infer', () => {
  it('is a command', () => {
    expect(COMMAND_NAMES).toContain('infer')
  })

  it('lists the families it supports', async () => {
    const { code, envelope } = await infer({}, 'list')
    expect(code).toBe(0)
    expect((envelope.outputs as { id: string }[]).map((output) => output.id)).toEqual([
      'embedding.create',
      'image.generate',
      'model.list',
      'model.run',
      'web.search',
    ])
    expect(envelope.version).toBe(1)
  })

  it('answers a family it does not support with unknown_capability and exit 2', async () => {
    const { code, envelope } = await infer({}, 'video', 'generate', '--prompt', 'x')
    expect(code).toBe(2)
    expect(envelope).toMatchObject({ version: 1, ok: false, capability: 'video.generate', error: { code: 'unknown_capability' } })
  })

  it('fails model run with missing_credential and exit 1 when the model key is unset', async () => {
    const { code, envelope } = await infer({ LOOPCLAW_MODEL: 'openrouter/google/gemini-2.5-flash-lite' }, 'model', 'run', '--prompt', 'hi')
    expect(code).toBe(1)
    expect(envelope).toMatchObject({ ok: false, error: { code: 'missing_credential' } })
  })

  it('fails embedding create with missing_credential naming the variable', async () => {
    const { envelope } = await infer({}, 'embedding', 'create', '--text', 'hello')
    expect(envelope).toMatchObject({ ok: false, error: { code: 'missing_credential', message: expect.stringContaining('OPENROUTER_API_KEY') as unknown } })
  })

  it('lists the recommended models on the OpenRouter route', async () => {
    const { code, envelope } = await infer({}, 'model', 'list')
    expect(code).toBe(0)
    expect((envelope.outputs as { reference: string }[]).every((output) => output.reference.startsWith('openrouter/'))).toBe(true)
  })

  it('never prints a key value, even in a failure', async () => {
    const key = 'sk-or-very-secret-value-0123456789'
    const h = harness()
    await runCli(['infer', 'web', 'search', '--query', key], { ...h.io, env: { ...h.io.env, OPENROUTER_API_KEY: key } })
    expect(h.stdout()).not.toContain(key)
  })
})
