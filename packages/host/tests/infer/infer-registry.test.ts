import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AgentOptions, RunResult } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import {
  createInferRegistry,
  embeddingCreateCapability,
  type EmbeddingProvider,
  imageGenerateCapability,
  INFER_ENVELOPE_VERSION,
  type InferCapability,
  inferExitCode,
  modelListCapability,
  modelRunCapability,
  webSearchCapability,
} from '../../src/infer/index.js'
import { RECOMMENDED_MODELS } from '../../src/models/index.js'

const echo: InferCapability = {
  id: 'echo.say',
  description: 'echo',
  usage: '--text <text>',
  run: (args) => Promise.resolve({ outputs: [{ text: args.flags.get('text')?.[0] }] }),
}

describe('createInferRegistry', () => {
  it('wraps a result in a versioned success envelope', async () => {
    const envelope = await createInferRegistry([echo]).run(['echo', 'say', '--text', 'hi'])
    expect(envelope).toMatchObject({
      version: INFER_ENVELOPE_VERSION,
      ok: true,
      capability: 'echo.say',
      outputs: [{ text: 'hi' }],
    })
    expect(inferExitCode(envelope)).toBe(0)
  })

  it('answers an unknown capability with a usage failure, exit 2', async () => {
    const envelope = await createInferRegistry([echo]).run(['video', 'generate'])
    expect(envelope).toEqual({
      version: INFER_ENVELOPE_VERSION,
      ok: false,
      capability: 'video.generate',
      error: {
        code: 'unknown_capability',
        message: expect.stringContaining('infer list') as unknown,
      },
    })
    expect(inferExitCode(envelope)).toBe(2)
  })

  it('refuses a flag with no value as invalid_input', async () => {
    const envelope = await createInferRegistry([echo]).run(['echo', 'say', '--text'])
    expect(envelope).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  })

  it('reports an unexpected throw as internal, exit 1, instead of throwing', async () => {
    const broken: InferCapability = { ...echo, run: () => Promise.reject(new Error('boom')) }
    const envelope = await createInferRegistry([broken]).run(['echo', 'say'])
    expect(envelope).toMatchObject({ ok: false, error: { code: 'internal', message: 'boom' } })
    expect(inferExitCode(envelope)).toBe(1)
  })

  it('lists the capabilities with their usage', async () => {
    const envelope = await createInferRegistry([echo]).run(['list'])
    expect(envelope).toMatchObject({
      ok: true,
      capability: 'list',
      outputs: [{ id: 'echo.say', usage: '--text <text>' }],
    })
  })

  it('refuses a capability id that is not family.action at construction', () => {
    expect(() => createInferRegistry([{ ...echo, id: 'Echo' }])).toThrow(/family/)
  })
})

const finished = (text: string): RunResult =>
  ({
    id: 'r',
    status: 'finished',
    result: text,
    usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4 },
  }) as RunResult

describe('modelRunCapability', () => {
  it('runs one turn with no builtin tools and outputs its text and usage', async () => {
    const calls: AgentOptions[] = []
    const capability = modelRunCapability({
      defaultModel: 'openrouter/a/b',
      credentialFor: () => ({ apiKey: 'k' }),
      prompt: (_message, options) => {
        calls.push(options)
        return Promise.resolve(finished('pong'))
      },
    })
    const envelope = await createInferRegistry([capability]).run([
      'model',
      'run',
      '--prompt',
      'ping',
    ])
    expect(envelope).toMatchObject({
      ok: true,
      provider: 'openrouter',
      model: 'openrouter/a/b',
      outputs: [{ text: 'pong' }],
      usage: { totalTokens: 4 },
    })
    expect(calls[0]?.withheldBuiltinTools).toEqual(['shell', 'memory_search', 'memory_get'])
  })

  it('fails missing_credential naming the variable before any call', async () => {
    let called = false
    const capability = modelRunCapability({
      defaultModel: 'openrouter/a/b',
      credentialFor: () => ({ missing: 'OPENROUTER_API_KEY' }),
      prompt: () => {
        called = true
        return Promise.resolve(finished('x'))
      },
    })
    const envelope = await createInferRegistry([capability]).run([
      'model',
      'run',
      '--prompt',
      'ping',
    ])
    expect(envelope).toMatchObject({
      ok: false,
      error: {
        code: 'missing_credential',
        message: expect.stringContaining('OPENROUTER_API_KEY') as unknown,
      },
    })
    expect(called).toBe(false)
  })

  it('maps a run that ended in error to provider_failed and an empty answer to empty_output', async () => {
    const failing = modelRunCapability({
      defaultModel: 'm/x',
      credentialFor: () => ({ apiKey: 'k' }),
      prompt: () =>
        Promise.resolve({ id: 'r', status: 'error', error: { message: 'HTTP 400' } } as RunResult),
    })
    expect(
      await createInferRegistry([failing]).run(['model', 'run', '--prompt', 'p']),
    ).toMatchObject({ error: { code: 'provider_failed' } })
    const empty = modelRunCapability({
      defaultModel: 'm/x',
      credentialFor: () => ({ apiKey: 'k' }),
      prompt: () => Promise.resolve(finished(' ')),
    })
    expect(await createInferRegistry([empty]).run(['model', 'run', '--prompt', 'p'])).toMatchObject(
      { error: { code: 'empty_output' } },
    )
  })

  it('refuses an unknown flag rather than running with a default', async () => {
    const capability = modelRunCapability({
      defaultModel: 'm/x',
      credentialFor: () => ({ apiKey: 'k' }),
      prompt: () => Promise.resolve(finished('x')),
    })
    expect(
      await createInferRegistry([capability]).run([
        'model',
        'run',
        '--prompt',
        'p',
        '--modle',
        'y',
      ]),
    ).toMatchObject({
      error: { code: 'invalid_input', message: 'unknown flag --modle' },
    })
  })
})

const fakeEmbeddings = (failWith?: { code: string }): EmbeddingProvider => ({
  id: 'fake',
  defaultModel: 'fake-1',
  create: () =>
    failWith === undefined
      ? Promise.resolve({
          model: 'fake-1',
          dimension: 2,
          embed: (texts) => Promise.resolve(texts.map(() => [0.1, 0.2])),
        })
      : Promise.reject(Object.assign(new Error('refused'), failWith)),
})

describe('embeddingCreateCapability', () => {
  it('outputs one vector per text', async () => {
    const capability = embeddingCreateCapability({
      defaultProvider: 'fake',
      providers: { fake: fakeEmbeddings() },
      credentialFor: () => ({ apiKey: 'k' }),
    })
    const envelope = await createInferRegistry([capability]).run([
      'embedding',
      'create',
      '--text',
      'a',
      '--text',
      'b',
    ])
    expect(envelope).toMatchObject({
      ok: true,
      provider: 'fake',
      model: 'fake-1',
      outputs: [
        { index: 0, dimension: 2 },
        { index: 1, dimension: 2 },
      ],
    })
  })

  it("maps the SDK's unknown-model refusal to invalid_input", async () => {
    const capability = embeddingCreateCapability({
      defaultProvider: 'fake',
      providers: { fake: fakeEmbeddings({ code: 'embedding_unknown_model' }) },
      credentialFor: () => ({ apiKey: 'k' }),
    })
    expect(
      await createInferRegistry([capability]).run([
        'embedding',
        'create',
        '--text',
        'a',
        '--model',
        'nope',
      ]),
    ).toMatchObject({
      error: { code: 'invalid_input' },
    })
  })
})

describe('imageGenerateCapability', () => {
  it('writes the image to a new file and never replaces one', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'infer-image-'))
    const capability = imageGenerateCapability({
      endpoint: { provider: 'openai', model: 'gpt-image-1', apiKey: 'k' },
      cwd,
      generate: () =>
        Promise.resolve({ image: new Uint8Array([137, 80, 78, 71]), mimeType: 'image/png' }),
    })
    const registry = createInferRegistry([capability])
    const envelope = await registry.run([
      'image',
      'generate',
      '--prompt',
      'a cat',
      '--output',
      'cat.png',
    ])
    expect(envelope).toMatchObject({
      ok: true,
      outputs: [{ path: join(cwd, 'cat.png'), mimeType: 'image/png', size: 4 }],
    })
    expect(readFileSync(join(cwd, 'cat.png'))).toHaveLength(4)
    expect(
      await registry.run(['image', 'generate', '--prompt', 'a cat', '--output', 'cat.png']),
    ).toMatchObject({ error: { code: 'invalid_input' } })
  })

  it('fails missing_credential while image generation is off', async () => {
    const capability = imageGenerateCapability({
      endpoint: { off: 'set LOOPCLAW_IMAGE_MODEL' },
      cwd: tmpdir(),
    })
    expect(
      await createInferRegistry([capability]).run([
        'image',
        'generate',
        '--prompt',
        'x',
        '--output',
        'y.png',
      ]),
    ).toMatchObject({
      error: {
        code: 'missing_credential',
        message: expect.stringContaining('LOOPCLAW_IMAGE_MODEL') as unknown,
      },
    })
  })
})

describe('webSearchCapability', () => {
  it('outputs at most limit hits', async () => {
    const hit = { title: 't', url: 'https://example.com', snippet: 's' }
    const capability = webSearchCapability({
      search: { provider: 'brave', query: () => Promise.resolve([hit, hit, hit]) },
    })
    const envelope = await createInferRegistry([capability]).run([
      'web',
      'search',
      '--query',
      'q',
      '--limit',
      '2',
    ])
    expect(envelope).toMatchObject({ ok: true, provider: 'brave', outputs: [hit, hit] })
  })

  it('refuses a limit out of range', async () => {
    const capability = webSearchCapability({ search: { off: 'no key' } })
    expect(
      await createInferRegistry([capability]).run([
        'web',
        'search',
        '--query',
        'q',
        '--limit',
        '50',
      ]),
    ).toMatchObject({
      error: { code: 'invalid_input' },
    })
  })
})

describe('modelListCapability', () => {
  it('lists the recommended models in order with the reference for the route', async () => {
    const envelope = await createInferRegistry([modelListCapability('openrouter')]).run([
      'model',
      'list',
    ])
    expect(envelope.ok).toBe(true)
    const outputs = envelope.ok ? envelope.outputs : []
    expect(outputs.map((output) => output.id)).toEqual(RECOMMENDED_MODELS.map((model) => model.id))
    expect(outputs[0]).toMatchObject({
      reference: `openrouter/${RECOMMENDED_MODELS[0]!.openrouter}`,
    })
  })
})
