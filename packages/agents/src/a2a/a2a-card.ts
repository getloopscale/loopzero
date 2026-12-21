/**
 * The agent card of A2A protocol 1.0, for an agent served by `createA2AServer`.
 *
 * The card lists one JSON-RPC interface at the A2A endpoint for 1.0 and, unless turned off, the same
 * endpoint again for 0.3, which the server answers through the SDK's compatibility layer.
 *
 * A card can be signed (spec section 8.4) with a signer from the SDK's
 * `generateAgentCardSignature`, which signs the JCS form of the card as a JWS.
 */
import { AgentCard, type AgentCardSignatureGenerator, type SecurityScheme } from '@a2a-js/sdk'

/** How a caller authenticates to the A2A endpoint. */
export type A2ACardSecurity =
  | { readonly type: 'bearer'; readonly bearerFormat?: string }
  | { readonly type: 'apiKey'; readonly header: string }

export interface A2ACardSkill {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly tags?: readonly string[]
}

export interface BuildA2ACardOptions {
  readonly name: string
  readonly description?: string
  /** Absolute URL of the A2A JSON-RPC endpoint. */
  readonly url: string
  /** The agent's own version. Default `1.0.0`. */
  readonly version?: string
  readonly streaming?: boolean
  readonly pushNotifications?: boolean
  readonly skills?: readonly A2ACardSkill[]
  readonly security?: A2ACardSecurity
  /** Also list the endpoint for protocol 0.3. Default true. */
  readonly legacyCompat?: boolean
  readonly provider?: { readonly organization: string; readonly url: string }
}

function scheme(security: A2ACardSecurity): SecurityScheme {
  return security.type === 'bearer'
    ? {
        scheme: {
          $case: 'httpAuthSecurityScheme',
          value: { description: '', scheme: 'Bearer', bearerFormat: security.bearerFormat ?? '' },
        },
      }
    : {
        scheme: {
          $case: 'apiKeySecurityScheme',
          value: { description: '', location: 'header', name: security.header },
        },
      }
}

/** Build a protocol 1.0 agent card. */
export function buildA2ACard(options: BuildA2ACardOptions): AgentCard {
  if (!/^https?:\/\//.test(options.url)) {
    throw new TypeError(`buildA2ACard: url must be absolute, got "${options.url}"`)
  }
  const versions = options.legacyCompat === false ? ['1.0'] : ['1.0', '0.3']
  const securityName = options.security?.type
  return {
    name: options.name,
    description: options.description ?? `LoopZero agent "${options.name}".`,
    supportedInterfaces: versions.map((protocolVersion) => ({
      url: options.url,
      protocolBinding: 'JSONRPC',
      tenant: '',
      protocolVersion,
    })),
    provider: options.provider === undefined ? undefined : { ...options.provider },
    version: options.version ?? '1.0.0',
    capabilities: {
      streaming: options.streaming ?? true,
      pushNotifications: options.pushNotifications ?? false,
      extensions: [],
    },
    securitySchemes:
      options.security === undefined || securityName === undefined
        ? {}
        : { [securityName]: scheme(options.security) },
    securityRequirements:
      securityName === undefined ? [] : [{ schemes: { [securityName]: { list: [] } } }],
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: (options.skills ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      tags: [...(s.tags ?? [])],
      examples: [],
      inputModes: [],
      outputModes: [],
      securityRequirements: [],
    })),
    signatures: [],
  }
}

/** The card as the wire carries it (ProtoJSON). */
export function a2aCardJson(card: AgentCard): unknown {
  return AgentCard.toJSON(card)
}

/** The card in the shape protocol 0.3 clients read: one `url`, the transport named beside it. */
function legacyCard(options: BuildA2ACardOptions): Record<string, unknown> {
  const security = options.security
  const name = security?.type
  return {
    name: options.name,
    description: options.description ?? `LoopZero agent "${options.name}".`,
    url: options.url,
    preferredTransport: 'JSONRPC',
    protocolVersion: '0.3.0',
    version: options.version ?? '1.0.0',
    capabilities: {
      streaming: options.streaming ?? true,
      pushNotifications: options.pushNotifications ?? false,
    },
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: (options.skills ?? []).map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      tags: [...(s.tags ?? [])],
    })),
    ...(security === undefined || name === undefined
      ? {}
      : {
          securitySchemes: {
            [name]:
              security.type === 'bearer'
                ? { type: 'http', scheme: 'bearer' }
                : { type: 'apiKey', in: 'header', name: security.header },
          },
          security: [{ [name]: [] }],
        }),
  }
}

/** How long a client may reuse the card before asking again, in seconds. */
const CARD_MAX_AGE_SECONDS = 300

/**
 * The 1.0 card, plus the three fields a 0.3 client finds the endpoint by. A client reading the
 * card as 1.0 ignores fields it does not declare, and a 0.3 client that sent no version header
 * still finds `url`.
 */
async function cardWithLegacyHints(
  options: BuildA2ACardOptions,
  sign: AgentCardSignatureGenerator | undefined,
): Promise<unknown> {
  const built = buildA2ACard(options)
  const card = a2aCardJson(sign === undefined ? built : await signedOnce(sign, built)) as Record<
    string,
    unknown
  >
  if (options.legacyCompat === false) return card
  return { ...card, url: options.url, preferredTransport: 'JSONRPC', protocolVersion: '0.3.0' }
}

/** How many signed cards each signer keeps; the card's url can follow the request's host. */
const SIGNED_CARDS_KEPT = 32

const signedCards = new WeakMap<AgentCardSignatureGenerator, Map<string, Promise<AgentCard>>>()

/**
 * Sign a card once per signer and content. A signature over ES256 differs on every call, so signing
 * per request would change the `ETag` each time and defeat the client's cache.
 */
function signedOnce(sign: AgentCardSignatureGenerator, card: AgentCard): Promise<AgentCard> {
  let cards = signedCards.get(sign)
  if (cards === undefined) {
    cards = new Map()
    signedCards.set(sign, cards)
  }
  const key = JSON.stringify(AgentCard.toJSON(card))
  const known = cards.get(key)
  if (known !== undefined) return known
  const signing = sign(card)
  // A signer that fails is not remembered: the next request tries again.
  signing.catch(() => cards.delete(key))
  if (cards.size >= SIGNED_CARDS_KEPT) {
    const oldest = cards.keys().next().value
    if (oldest !== undefined) cards.delete(oldest)
  }
  cards.set(key, signing)
  return signing
}

export interface A2ACardResponseOptions {
  /** Sign the 1.0 card, e.g. with `generateAgentCardSignature(privateKey, { alg, kid, typ })`. */
  readonly sign?: AgentCardSignatureGenerator
}

/**
 * Answer a request for the agent card, with an `ETag`, a `Cache-Control` lifetime and `304` for a
 * matching `If-None-Match`. A client that asks for `A2A-Version: 0.3` gets the 0.3 card; any other
 * request gets the 1.0 card, because discovery comes before a client knows which version to ask.
 */
export async function a2aCardResponse(
  options: BuildA2ACardOptions,
  request: Request,
  response: A2ACardResponseOptions = {},
): Promise<Response> {
  const asked = request.headers.get('a2a-version')
  const legacy = options.legacyCompat !== false && asked?.startsWith('0.') === true
  const body = JSON.stringify(
    legacy ? legacyCard(options) : await cardWithLegacyHints(options, response.sign),
  )
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  const etag = `W/"${hex.slice(0, 16)}"`
  const headers = {
    etag,
    'cache-control': `public, max-age=${String(CARD_MAX_AGE_SECONDS)}`,
    vary: 'A2A-Version',
    'content-type': 'application/json; charset=utf-8',
  }
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(body, { status: 200, headers })
}
