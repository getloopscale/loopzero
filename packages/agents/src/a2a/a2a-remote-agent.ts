/**
 * A remote agent found by its A2A card, whatever product serves it.
 *
 * The wire is the official `@a2a-js/sdk` client, which speaks protocol 1.0 and 0.3. This module owns
 * what the protocol leaves to the caller: which address may see the credential, and how a task that
 * is still working becomes one answer.
 */
import { type Message, type Part, Role, type Task, TaskState } from '@a2a-js/sdk'
import {
  type Client,
  ClientFactory,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
  RestTransportFactory,
} from '@a2a-js/sdk/client'
import { A2AError } from '@a2a-js/sdk/errors'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import type { A2AAuth } from './a2a-client.js'

export interface FindA2AAgentOptions {
  /** Where the agent is: its origin, or any address of it, such as the endpoint its card names. */
  readonly address: string
  readonly auth?: A2AAuth
  /** Static headers merged into every request. */
  readonly headers?: Readonly<Record<string, string>>
  readonly fetchImpl?: typeof fetch
  readonly signal?: AbortSignal
}

export interface A2ARemoteAgent {
  /** The name on its card. */
  readonly name: string
  /** The description on its card, empty when it has none. */
  readonly description: string
  /**
   * Rejects with {@link A2AUnauthorizedError} when the agent does not take the credential. It asks for
   * a task that does not exist, so it starts no work.
   */
  checkAccess(signal?: AbortSignal): Promise<void>
  /** Gives it one piece of work and resolves to its answer, however long the task stays working. */
  ask(message: string, signal?: AbortSignal): Promise<string>
}

/** The remote refused the credential. */
export class A2AUnauthorizedError extends LoopZeroAgentError {
  override readonly name = 'A2AUnauthorizedError'
  constructor(address: string) {
    super(`The A2A agent at ${address} does not accept this credential`, {
      code: 'A2A_UNAUTHORIZED',
      isRetryable: false,
    })
  }
}

/** No agent card answers at the address. */
export class A2ACardNotFoundError extends LoopZeroAgentError {
  override readonly name = 'A2ACardNotFoundError'
  constructor(address: string, options?: ErrorOptions) {
    super(`No A2A agent card answers at ${address}`, {
      code: 'A2A_CARD_NOT_FOUND',
      isRetryable: true,
      ...options,
    })
  }
}

const CARD_PATH = '/.well-known/agent-card.json'
const POLL_MS = 1_500

const UNFINISHED: ReadonlySet<TaskState> = new Set([
  TaskState.TASK_STATE_UNSPECIFIED,
  TaskState.TASK_STATE_SUBMITTED,
  TaskState.TASK_STATE_WORKING,
])

/** States that carry an answer. An agent that asks something back did answer. */
const ANSWERED: ReadonlySet<TaskState> = new Set([
  TaskState.TASK_STATE_COMPLETED,
  TaskState.TASK_STATE_INPUT_REQUIRED,
])

function textOf(parts: readonly Part[]): string {
  return parts
    .flatMap((part) => (part.content?.$case === 'text' ? [part.content.value] : []))
    .join('\n')
}

/** What a task says: its artifacts, which hold the result, else the message of its status. */
function answerOf(task: Task): string {
  const artifacts = task.artifacts.map((artifact) => textOf(artifact.parts)).filter(Boolean)
  return artifacts.length > 0 ? artifacts.join('\n') : textOf(task.status?.message?.parts ?? [])
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const stop = () => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error(String(signal?.reason)))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

/**
 * Finds the agent at an address by its card.
 *
 * The credential goes only to the origin of `address`. A card may name another origin, because the
 * agent sits behind a proxy or because somebody changed it; its path is used on the origin given here.
 */
export async function findA2AAgent(options: FindA2AAgentOptions): Promise<A2ARemoteAgent> {
  const { auth, signal } = options
  const doFetch = options.fetchImpl ?? fetch
  const address = new URL(options.address)
  const credential: Record<string, string> = {
    ...options.headers,
    ...(auth?.apiKey ? { [auth.apiKey.header]: auth.apiKey.value } : {}),
    ...(auth?.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}),
  }

  const send: typeof fetch = async (input, init) => {
    const named = new URL(input instanceof Request ? input.url : String(input))
    const url = new URL(named.pathname + named.search, address.origin)
    const headers = new Headers(init?.headers)
    for (const [name, value] of Object.entries(credential)) headers.set(name, value)
    // A redirect could carry the credential elsewhere.
    const answer = await doFetch(url.href, { ...init, headers, redirect: 'error' })
    if (answer.status === 401 || answer.status === 403) {
      await answer.body?.cancel().catch(() => undefined)
      throw new A2AUnauthorizedError(address.origin)
    }
    return answer
  }

  const legacyCompat = { enabled: true }
  const cards = new DefaultAgentCardResolver({
    legacyCompat,
    fetchImpl: (input, init) =>
      doFetch(input, { ...init, redirect: 'error', ...(signal ? { signal } : {}) }),
  })
  const factory = new ClientFactory({
    cardResolver: cards,
    transports: [
      new JsonRpcTransportFactory({ fetchImpl: send, legacyCompat }),
      new RestTransportFactory({ fetchImpl: send, legacyCompat }),
    ],
  })

  const card = await readCard(cards, address)
  signal?.throwIfAborted()
  const client = await factory.createFromAgentCard(card)
  return {
    name: card.name,
    description: card.description,
    checkAccess: (abort) => checkAccess(client, abort),
    ask: (message, abort) => ask(client, message, abort),
  }
}

/** The card under the address itself, for a server with many agents, else the one of its origin. */
async function readCard(cards: DefaultAgentCardResolver, address: URL) {
  const path = address.pathname.endsWith('/') ? address.pathname.slice(0, -1) : address.pathname
  const places = path.endsWith('.json') ? [path] : new Set([path + CARD_PATH, CARD_PATH])
  let cause: unknown
  for (const place of places) {
    try {
      return await cards.resolve(address.origin, place)
    } catch (error) {
      cause = error
    }
  }
  throw new A2ACardNotFoundError(address.href, { cause })
}

async function checkAccess(client: Client, signal?: AbortSignal): Promise<void> {
  try {
    await client.getTask({ tenant: '', id: crypto.randomUUID(), historyLength: 0 }, { signal })
  } catch (error) {
    signal?.throwIfAborted()
    // An agent that let us in says, in the protocol, that the task is unknown or that it keeps none.
    if (!(error instanceof A2AError)) throw error
  }
}

async function ask(client: Client, message: string, signal?: AbortSignal): Promise<string> {
  let result: Message | Task = await client.sendMessage(
    {
      tenant: '',
      metadata: {},
      message: {
        messageId: crypto.randomUUID(),
        contextId: '',
        taskId: '',
        role: Role.ROLE_USER,
        parts: [
          { content: { $case: 'text', value: message }, metadata: {}, filename: '', mediaType: '' },
        ],
        metadata: {},
        extensions: [],
        referenceTaskIds: [],
      },
      // A long task would outlive the request that started it, so the answer is asked for later.
      configuration: {
        acceptedOutputModes: ['text/plain'],
        returnImmediately: true,
        historyLength: 0,
        taskPushNotificationConfig: undefined,
      },
    },
    { signal },
  )
  if ('messageId' in result) return said(textOf(result.parts))

  let state = stateOf(result)
  while (UNFINISHED.has(state)) {
    await wait(POLL_MS, signal)
    result = await client.getTask({ tenant: '', id: result.id, historyLength: 0 }, { signal })
    state = stateOf(result)
  }
  const answer = answerOf(result)
  if (ANSWERED.has(state)) return said(answer)
  const ended = TaskState[state].replace('TASK_STATE_', '').toLowerCase().replaceAll('_', ' ')
  const reason = answer === '' ? '' : `: ${answer}`
  throw new Error(`the task ended as ${ended}${reason}`)
}

/** A finished task with no text would reach the model as an answer that says nothing. */
function said(answer: string): string {
  if (answer.trim() === '') throw new Error('it answered nothing')
  return answer
}

function stateOf(task: Task): TaskState {
  return task.status?.state ?? TaskState.TASK_STATE_UNSPECIFIED
}
