/**
 * getloopscale/loopzero#102, through `createSdkAgentStream`: the served path drives the real
 * translator over a mocked `loopzero-sdk` run, so what reaches the stream is what the adapter builds
 * from the run's `events()` and its `wait()` outcome.
 */
import { RateLimitError } from 'loopzero-sdk/errors'
import { afterEach, describe, expect, it, vi } from 'vitest'

interface SdkMsg {
  type: string
  [k: string]: unknown
}

const h = vi.hoisted(() => ({
  messages: [] as SdkMsg[],
  outcome: {} as Record<string, unknown>,
}))

vi.mock('loopzero-sdk', () => ({
  Agent: {
    getOrCreate: () =>
      Promise.resolve({
        send: () =>
          Promise.resolve({
            events: async function* () {
              for (const m of h.messages) yield { kind: 'message', message: m }
            },
            stream: async function* () {
              for (const m of h.messages) yield m
            },
            wait: async () => h.outcome,
          }),
        dispose: () => Promise.resolve(),
      }),
  },
  Tool: { create: (spec: unknown) => spec },
}))

const { createSdkAgentStream } = await import('../../src/bridge/sdk-adapter.js')
const { applyCapabilities } = await import('../../src/capability/capability.js')
await import('reflect-metadata')

const BARE_ERROR: SdkMsg = { type: 'status', agent_id: 'a', run_id: 'r', status: 'ERROR' }

async function drain(messages: SdkMsg[], outcome: Record<string, unknown>) {
  h.messages = messages
  h.outcome = outcome
  const factory = createSdkAgentStream(applyCapabilities([]), [], 'test-key', {
    model: 'openai/gpt-4o-mini',
  })
  const out: { type: string; [k: string]: unknown }[] = []
  for await (const ev of factory('hi', 's1')) out.push(ev)
  return out
}

afterEach(() => {
  h.messages = []
  h.outcome = {}
})

describe('a failed SDK run reaches the stream with its cause', () => {
  it('takes the message and code that only wait().error carries', async () => {
    const out = await drain([BARE_ERROR], {
      status: 'error',
      error: { message: 'the provider refused the request', code: 'invalid_request' },
    })
    expect(out.filter((e) => e.type === 'error')).toEqual([
      expect.objectContaining({
        code: 'invalid_request',
        message: 'the provider refused the request',
        retryable: false,
      }),
    ])
  })

  it('follows the typed cause: retryable, its status code, and reachable as cause', async () => {
    const cause = new RateLimitError('openai API error: rate_limit (HTTP 429)', {
      code: 'rate_limit',
      metadata: {
        provider: 'openai',
        endpoint: '/v1/responses',
        code: 'rate_limit',
        statusCode: 429,
      },
    })
    const out = await drain([BARE_ERROR], {
      status: 'error',
      error: { message: cause.message, code: 'rate_limit', cause },
    })
    const errors = out.filter((e) => e.type === 'error')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      code: 'rate_limit',
      message: 'openai API error: rate_limit (HTTP 429)',
      retryable: true,
      statusCode: 429,
    })
    expect((errors[0] as { cause?: unknown }).cause).toBe(cause)
  })

  it('names the run status when neither the status nor wait() says anything', async () => {
    const out = await drain([BARE_ERROR], { status: 'error' })
    const errors = out.filter((e) => e.type === 'error')
    expect(errors).toHaveLength(1)
    expect(String(errors[0]?.message)).toContain('ERROR')
    expect(errors[0]?.message).not.toBe('Agent error')
  })

  it('a terminal error after a non-terminal one repeats the first failure, not a placeholder', async () => {
    const out = await drain(
      [
        { type: 'status', agent_id: 'a', run_id: 'r', status: 'ERROR', message: 'quota exhausted' },
        {
          type: 'assistant',
          agent_id: 'a',
          run_id: 'r',
          message: { role: 'assistant', content: [{ type: 'text', text: 'late text' }] },
        },
      ],
      { status: 'error', error: { message: 'quota exhausted' } },
    )
    const last = out.at(-1)
    expect(last).toMatchObject({ type: 'error', code: 'RUN_FAILED' })
    expect(String(last?.message)).toContain('quota exhausted')
  })
})
