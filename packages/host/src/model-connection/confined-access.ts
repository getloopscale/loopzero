import { CODEX_PROVIDER, isSubscriptionRoute } from 'loopzero-agents/auth'
import { CHATGPT_CODEX_BASE_URL } from 'loopzero-sdk/auth'
import type { CredentialRequest, CredentialRule } from 'loopzero-sdk/sandbox'

import { isKeyProvider, type KeyProvider, providerOf } from './providers.js'

/** How a program in a container reaches one model through the egress proxy, without the key itself. */
export interface ConfinedModelAccess {
  readonly provider: string
  /** What the program is told its key is. The proxy puts the real one in its place. */
  readonly key: string
  /** For the `credentials` of the egress proxy. They let requests for an answer pass, and nothing else. */
  readonly rules: readonly CredentialRule[]
}

/** Where the real credentials come from, read at each request. */
export interface CredentialSource {
  keyOf(provider: KeyProvider): string
  chatGptToken(): Promise<string>
  chatGptAccount(): string
}

const ONLY_ANSWERS = {
  openrouter: {
    host: 'openrouter.ai',
    header: 'authorization',
    prefix: 'sk-or-',
    paths: ['/api/v1/chat/completions'],
  },
  openai: {
    host: 'api.openai.com',
    header: 'authorization',
    prefix: 'sk-',
    paths: ['/v1/chat/completions', '/v1/responses'],
  },
  anthropic: {
    host: 'api.anthropic.com',
    header: 'x-api-key',
    prefix: 'sk-ant-',
    paths: ['/v1/messages'],
  },
} as const satisfies Record<KeyProvider, object>

const askingAt =
  (paths: readonly string[]) =>
  ({ method, path }: CredentialRequest): boolean =>
    method === 'POST' && paths.includes(path)

export function confinedAccessTo(model: string, source: CredentialSource): ConfinedModelAccess {
  if (isSubscriptionRoute(model)) return chatGptAccess(source)
  const provider = providerOf(model)
  if (!isKeyProvider(provider)) {
    throw new Error(`No confined access to "${model}": its provider is not one a key is kept for.`)
  }
  const { host, header, prefix, paths } = ONLY_ANSWERS[provider]
  const key = `${prefix}loopzero-${provider}`
  const value = () => source.keyOf(provider)
  return {
    key,
    provider,
    rules: [{ host, header, placeholder: key, permit: askingAt(paths), value }],
  }
}

function chatGptAccess(source: CredentialSource): ConfinedModelAccess {
  const { host, pathname } = new URL(CHATGPT_CODEX_BASE_URL)
  const key = 'sk-loopzero-chatgpt'
  return {
    key,
    provider: CODEX_PROVIDER.name,
    rules: [
      {
        host,
        header: 'authorization',
        placeholder: key,
        permit: askingAt([`${pathname}/responses`]),
        value: () => source.chatGptToken(),
      },
      {
        host,
        header: 'chatgpt-account-id',
        placeholder: 'loopzero-account',
        value: () => source.chatGptAccount(),
      },
    ],
  }
}
