/**
 * getloopscale/loopzero#102: a failed run must reach the app and the delegating agent with the cause
 * it failed with, not as a bare "Agent error".
 *
 * Each block exercises one path a failed run takes to its consumer. The typed causes are the SDK's own
 * classes (`loopzero-sdk/errors`), built with the metadata shape its provider mapper fills in.
 */
import { LoopZeroAgentError, RateLimitError } from 'loopzero-sdk/errors'
import { describe, expect, it } from 'vitest'

import type { AgentStreamEvent } from '../../src/bridge/agent-stream-events.js'
import { delegationPortFromAgentFactory } from '../../src/bridge/delegation-port-from-factory.js'
import { DelegationError } from '../../src/bridge/delegation-types.js'
import { type SdkMessage, translateSdkEvent } from '../../src/bridge/event-translator.js'
import { withGuardrails, withTypedStream } from '../../src/bridge/handle-wrappers.js'
import type { SdkAgentHandle } from '../../src/bridge/sdk-adapter.js'
import { runAgentTurn } from '../../src/bridge/run-agent-turn.js'
import { runOutcome } from '../../src/bridge/timeline-turn.js'
import type { Guardrail } from '../../src/guardrails/index.js'
import { AgentRunner } from '../../src/index.js'
import { applyCapabilities } from '../../src/capability/capability.js'
import { ModelCapability } from '../../src/capability/capabilities.js'
import { MainLoopCapability } from '../../src/capability/agent-capabilities.js'
import type { StreamEvent } from '../../src/bridge/agent-sse-handler.js'

const RUN = 'run-102'

function rateLimited(): RateLimitError {
  return new RateLimitError('openai API error: rate_limit (HTTP 429)', {
    code: 'rate_limit',
    metadata: {
      provider: 'openai',
      endpoint: '/v1/chat/completions',
      code: 'rate_limit',
      statusCode: 429,
      raw: { error: { message: 'provider body that must stay on the server' } },
    },
  })
}

function causeOf(event: unknown): unknown {
  return (event as { cause?: unknown }).cause
}

interface FakeOutcome {
  status?: string
  result?: string
  error?: { message: string; code?: string; cause?: unknown }
}

/** A handle whose one turn streams `messages` and then resolves `outcome`. */
function fakeHandle(messages: SdkMessage[], outcome: FakeOutcome): SdkAgentHandle<SdkMessage> {
  return {
    agentId: 'worker',
    dispose: () => Promise.resolve(),
    send: () =>
      Promise.resolve({
        wait: () => Promise.resolve(outcome),
        stream: async function* () {
          for (const message of messages) yield message
        },
      }),
  }
}

const passing: Guardrail = { name: 'pass', checkOutput: () => ({ action: 'allow' }) }

async function drain<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of iterable) out.push(item)
  return out
}

describe('the status translator keeps what the status message carries', () => {
  it('reads the message, status code and retryability of an error object on the status', () => {
    const [event] = translateSdkEvent(
      {
        type: 'status',
        agent_id: 'a',
        run_id: RUN,
        status: 'ERROR',
        error: { type: 'rate_limit', message: 'slow down', status: 429 },
      } as unknown as SdkMessage,
      RUN,
    )
    expect(event).toMatchObject({
      type: 'error',
      message: 'slow down',
      retryable: true,
      statusCode: 429,
    })
  })

  it('names the run status when the status message carries nothing at all', () => {
    const [event] = translateSdkEvent(
      { type: 'status', agent_id: 'a', run_id: RUN, status: 'EXPIRED' },
      RUN,
    )
    expect(event).toMatchObject({ type: 'error', retryable: false })
    expect((event as { message: string }).message).toContain('EXPIRED')
    expect((event as { message: string }).message).not.toBe('Agent error')
  })
})

describe('a typed served stream fills a bare failure from the run outcome', () => {
  const bareError: SdkMessage = { type: 'status', run_id: RUN, status: 'ERROR' }

  it('takes the message and code that only wait().error carries', async () => {
    const handle = withTypedStream(
      fakeHandle([bareError], {
        status: 'error',
        error: { message: 'the provider refused the request', code: 'invalid_request' },
      }),
    )
    const turn = await handle.send('go')
    const events = await drain(turn.stream!())
    expect(events).toEqual([
      expect.objectContaining({
        type: 'error',
        code: 'invalid_request',
        message: 'the provider refused the request',
        retryable: false,
      }),
    ])
  })

  it('follows a typed cause that is retryable and keeps it reachable but off the wire', async () => {
    const cause = rateLimited()
    const handle = withTypedStream(
      fakeHandle([bareError], { status: 'error', error: { message: cause.message, cause } }),
    )
    const turn = await handle.send('go')
    const [event] = await drain(turn.stream!())
    expect(event).toMatchObject({
      type: 'error',
      code: 'rate_limit',
      message: 'openai API error: rate_limit (HTTP 429)',
      retryable: true,
      statusCode: 429,
    })
    expect(causeOf(event)).toBe(cause)
    expect(JSON.stringify(event)).not.toContain('provider body')
  })

  it('names the run status when the run ended in error with no detail anywhere', async () => {
    const handle = withTypedStream(fakeHandle([], { status: 'error' }))
    const turn = await handle.send('go')
    const [event] = await drain(turn.stream!())
    expect(event).toMatchObject({ type: 'error', retryable: false })
    expect((event as { message: string }).message).toContain('status error')
    expect((event as { message: string }).message).not.toBe('run error')
  })
})

describe('a guarded stream ends a failed run with the outcome message, once', () => {
  it('reports the message wait().error carries instead of a fixed placeholder', async () => {
    // The inner error event's own text stays withheld by the guarded stream; the outcome's does not.
    const innerError = { type: 'error', code: 'x', message: 'inner text' } as unknown as SdkMessage
    const handle = withGuardrails(
      fakeHandle([innerError], {
        status: 'error',
        error: { message: 'the provider is overloaded' },
      }),
      [passing],
    )
    const turn = await handle.send('go')
    expect(await drain(turn.stream!())).toEqual([
      { type: 'status', status: 'ERROR', message: 'the provider is overloaded' },
    ])
  })
})

describe('a delegation failure carries the cause', () => {
  it('a worker whose run failed with a typed cause rejects with that cause in its chain', async () => {
    const cause = rateLimited()
    const worker = fakeHandle([{ type: 'status', run_id: RUN, status: 'ERROR' }], {
      status: 'error',
      error: { message: cause.message, code: 'rate_limit', cause },
    })
    const error = await delegationPortFromAgentFactory(async () => worker)
      .run('t')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DelegationError)
    expect((error as Error).message).toContain('openai API error: rate_limit (HTTP 429)')
    const carrier = (error as DelegationError).cause
    expect(carrier).toBeInstanceOf(LoopZeroAgentError)
    expect(carrier).toMatchObject({ code: 'rate_limit', isRetryable: true })
    expect((carrier as Error).cause).toBe(cause)
  })

  it('a reflective round that failed keeps the first error, its code and its cause', async () => {
    const cause = rateLimited()
    const failure: StreamEvent = {
      type: 'error',
      code: 'rate_limit',
      message: 'openai API error: rate_limit (HTTP 429)',
      retryable: true,
    }
    Object.defineProperty(failure, 'cause', { value: cause, enumerable: false })
    const tail: AgentStreamEvent = {
      type: 'error',
      code: 'RUN_FAILED',
      message: 'The turn ended with an error.',
      retryable: false,
    }
    const runner = AgentRunner.fromSpec({
      compiled: applyCapabilities([
        new ModelCapability('test-model'),
        new MainLoopCapability({ maxIterations: 2 }),
      ]),
      name: 'video-script',
      strategy: 'plan-act-reflect',
    }).build()
    const error = await runner
      .run('go', {
        apiKey: 'k',
        streamFactory: () =>
          (async function* () {
            yield failure
            yield { type: 'text_delta', content: 'late' }
            yield tail as StreamEvent
          })(),
      })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DelegationError)
    expect((error as Error).message).toBe(
      'Delegation to agent "video-script" failed: openai API error: rate_limit (HTTP 429)',
    )
    const carrier = (error as DelegationError).cause
    expect(carrier).toMatchObject({ code: 'rate_limit', isRetryable: true })
    expect((carrier as Error).cause).toBe(cause)
  })
})

describe('a timeline turn reason names what the run reported', () => {
  it('includes the message of a run that ended in error', () => {
    const outcome = runOutcome(
      { status: 'error', error: { message: 'the provider is overloaded' } } as never,
      undefined,
    )
    expect(outcome).toMatchObject({ ok: false, code: 'turn_failed' })
    expect((outcome as { reason: string }).reason).toContain('the provider is overloaded')
  })

  it('adds what wait() reported to a streamed error that carried no message', () => {
    const outcome = runOutcome(
      { status: 'error', error: { message: 'the provider is overloaded' } } as never,
      'AGENT_ERROR: the run ended with status ERROR and reported no message',
    )
    expect((outcome as { reason: string }).reason).toContain('the provider is overloaded')
  })
})

describe('a turn run through runAgentTurn names what the run reported', () => {
  it('adds the wait() message to the reason of a run that streamed a bare failure', async () => {
    const outcome = await runAgentTurn({
      agent: {
        send: () =>
          Promise.resolve({
            stream: async function* () {
              yield { type: 'status', run_id: RUN, status: 'ERROR' }
            },
            wait: () =>
              Promise.resolve({
                status: 'error',
                error: { message: 'the provider is overloaded' },
              }),
          }),
      },
      message: 'go',
      runId: RUN,
      emit: () => undefined,
    })
    expect(outcome).toMatchObject({ ok: false, code: 'turn_failed' })
    expect((outcome as { reason: string }).reason).toContain('the provider is overloaded')
  })
})
