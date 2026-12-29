import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import {
  type CredentialStoreConfig,
  isSubscriptionRoute,
  KEYLESS_MODEL_KEY,
  loginWithApiKey,
  providerFromApiKeyPrefix,
  readAuthFile,
} from 'loopzero-agents/auth'
import { atomicWriteJson, withCwdMutex } from 'loopzero-agents/persistence'

import { createInferRegistry, modelRunCapability } from '../infer/index.js'

import {
  chatGptSignIn,
  chatGptToken,
  hasChatGpt,
  type SignIn,
  signInToChatGpt,
} from './chatgpt-sign-in.js'
import { type ConfinedModelAccess, confinedAccessTo } from './confined-access.js'
import {
  CHATGPT_DEFAULT,
  chatGptModels,
  type ConnectedModel,
  isKeyProvider,
  KEY_PROVIDERS,
  KEY_VARIABLES,
  type KeyProvider,
  modelsOf,
  OPENROUTER_FREE,
  providerOf,
} from './providers.js'

export type { ConnectedModel } from './providers.js'

export interface ModelConnectionOptions {
  /** Where the choice and the pasted key are kept. The key's file is readable by its owner only. */
  readonly dir: string
  /**
   * A model used until the owner chooses one, such as one named in the environment. Read each time.
   * It is ignored while what it runs on is not connected.
   */
  readonly fallbackModel?: () => string | undefined
}

/** What a screen shows. It never carries a key or a token. */
export interface ModelConnectionView {
  /** The model in use. Absent until one is connected. */
  readonly model?: string
  readonly models: readonly ConnectedModel[]
  /** Whether a ChatGPT sign-in is there. */
  readonly chatgpt: boolean
  /** The code of a sign-in that waits for the person, and the page to type it on. */
  readonly signIn?: { readonly url: string; readonly userCode: string }
  /** Why the last sign-in ended without an account. */
  readonly problem?: string
}

export type ModelRefusalCode =
  | 'not_a_key'
  | 'not_connected'
  | 'no_credit'
  | 'auth_failed'
  | 'rate_limit'
  | 'model_unavailable'
  | 'unknown'

/** Why a model or a key was not taken, with a sentence that says what the person can do. */
export interface ModelRefusal {
  readonly code: ModelRefusalCode
  readonly message: string
}

export interface ModelConnection {
  /** The model to run on, or `undefined` until one is connected. */
  current(): Promise<string | undefined>
  view(): Promise<ModelConnectionView>
  /** Use `model` from now on, after it answers once. Resolves to why not, or to nothing. */
  choose(model: string): Promise<ModelRefusal | undefined>
  /** Keep a pasted key, after a model answers with it. Resolves to why not, or to nothing. */
  saveKey(pasted: string): Promise<ModelRefusal | undefined>
  /**
   * Start a ChatGPT sign-in. Resolves when `view()` has a code to show, or a reason there is none; the
   * person ends it on OpenAI's page.
   */
  startChatGptSignIn(): Promise<void>
  /** End a sign-in that waits for the person. */
  stopChatGptSignIn(): void
  /** The key `model` runs on, or the word that stands for a sign-in or a model of this machine. */
  keyFor(model: string): string
  /** Let a program in a container ask `model`, and only that, without seeing the key. */
  confinedAccess(model: string): ConfinedModelAccess
}

const CHECK_MS = 30_000

const NO_CREDIT: ModelRefusal = {
  code: 'no_credit',
  message:
    'This account has no credit left, or reached its limit. Raise it on the site of the provider.',
}
const NOT_THIS_MODEL: ModelRefusal = {
  code: 'model_unavailable',
  message: 'Your account does not have this model. Choose another one.',
}
/** What a person can do about a refusal, by the code the SDK puts in its message. */
const REFUSALS: Readonly<Record<string, ModelRefusal>> = {
  auth_failed: {
    code: 'auth_failed',
    message: 'The provider does not accept this account or key. Check it on their site.',
  },
  quota_exceeded: NO_CREDIT,
  rate_limit: {
    code: 'rate_limit',
    message: 'The provider asks you to slow down. Try again in a moment.',
  },
  model_unavailable: NOT_THIS_MODEL,
  invalid_model: NOT_THIS_MODEL,
}

interface State {
  signIn?: SignIn
  keyRead?: boolean
}

/**
 * By directory and on `globalThis`: a server loads its routes and its daemons apart, and a sign-in
 * started in one copy of this module has to be seen in the other.
 */
const SLOT = Symbol.for('loopzero.model-connection')
function stateOf(dir: string): State {
  const shared = globalThis as { [SLOT]?: Map<string, State> }
  shared[SLOT] ??= new Map<string, State>()
  const state = shared[SLOT].get(dir) ?? {}
  shared[SLOT].set(dir, state)
  return state
}

const keyOf = (provider: KeyProvider): string => process.env[KEY_VARIABLES[provider]] ?? ''
const hasKey = (provider: KeyProvider): boolean => keyOf(provider) !== ''

/** Whether what the model runs on is here: a sign-in, a key, or nothing for a model of this machine. */
function canRun(model: string): boolean {
  if (isSubscriptionRoute(model)) return hasChatGpt()
  const provider = providerOf(model)
  return !isKeyProvider(provider) || hasKey(provider)
}

function keyFor(model: string): string {
  const provider = providerOf(model)
  return isKeyProvider(provider) && hasKey(provider) ? keyOf(provider) : KEYLESS_MODEL_KEY
}

/** Ask the model for one word. Resolves to why it did not answer, or to nothing. */
async function refusalOf(model: string, key: string): Promise<ModelRefusal | undefined> {
  const registry = createInferRegistry([
    modelRunCapability({ credentialFor: () => ({ apiKey: key }) }),
  ])
  const answer = await registry.run(
    ['model', 'run', '--model', model, '--prompt', 'Reply with the word ok.'],
    AbortSignal.timeout(CHECK_MS),
  )
  if (answer.ok) return undefined
  const { message } = answer.error
  // OpenRouter answers a spent key the way it answers a wrong one, except for these words.
  if (/limit exceeded|insufficient credits/i.test(message)) return NO_CREDIT
  const known = Object.entries(REFUSALS).find(([code]) => message.includes(`${code} (`))
  // Nobody wrote a sentence for the rest, and the provider's own words help more than none.
  return known?.[1] ?? { code: 'unknown', message }
}

/** The chosen model, in a file. A file that is not one stops here: the owner's choice was in it. */
function choiceIn(dir: string) {
  const path = join(dir, 'model.json')
  return {
    async read(): Promise<string | undefined> {
      let text: string
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the app names the directory
        text = await readFile(path, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
      const kept: unknown = JSON.parse(text)
      const model = (kept as { model?: unknown } | null)?.model
      if (model !== undefined && typeof model !== 'string') {
        throw new Error(`${path} is not valid: "model" must be a string.`)
      }
      return model
    },
    write: (model: string): Promise<void> =>
      withCwdMutex(path, () => atomicWriteJson(path, { model })),
  }
}

/**
 * The model an app runs on, connected by its owner on a screen. A key is kept in `dir` and put in the
 * variable the SDK reads, where it wins over one that was already there; the ChatGPT sign-in is kept
 * where the SDK looks for it.
 */
export function createModelConnection(options: ModelConnectionOptions): ModelConnection {
  const dir = resolve(options.dir)
  const state = stateOf(dir)
  const choice = choiceIn(dir)
  /** A file of its own: a store holds one credential, and a key would replace the sign-in. */
  const keyStore: CredentialStoreConfig = { home: dir, dirName: 'model', fileName: 'key.json' }

  function readSavedKey(): void {
    if (state.keyRead === true) return
    const saved = readAuthFile(keyStore)
    if (saved !== undefined && saved.type !== 'oauth' && isKeyProvider(saved.provider)) {
      process.env[KEY_VARIABLES[saved.provider]] = saved.api_key
    }
    state.keyRead = true
  }

  async function current(): Promise<string | undefined> {
    readSavedKey()
    const wanted = (await choice.read()) ?? options.fallbackModel?.()
    if (wanted !== undefined && wanted !== '' && canRun(wanted)) return wanted
    if (hasChatGpt()) return CHATGPT_DEFAULT
    const provider = KEY_PROVIDERS.find(hasKey)
    return provider === undefined ? undefined : modelsOf(provider).at(0)?.id
  }

  function stopChatGptSignIn(): void {
    state.signIn?.stop.abort()
    delete state.signIn
  }

  return {
    current,

    async view() {
      const model = await current()
      const connected = [
        ...(hasChatGpt() ? chatGptModels() : []),
        ...KEY_PROVIDERS.filter(hasKey).flatMap(modelsOf),
      ]
      // A model named in the environment may be outside the lists, and a screen has to show it.
      const listed = model === undefined || connected.some((one) => one.id === model)
      const { signIn } = state
      return {
        ...(model === undefined ? {} : { model }),
        models: listed ? connected : [{ id: model, label: model, from: 'Settings' }, ...connected],
        chatgpt: hasChatGpt(),
        ...(signIn?.code === undefined ? {} : { signIn: signIn.code }),
        ...(signIn?.problem === undefined ? {} : { problem: signIn.problem }),
      }
    },

    async choose(model) {
      readSavedKey()
      if (!canRun(model)) {
        return { code: 'not_connected', message: 'Connect the account this model runs on first.' }
      }
      const refusal = await refusalOf(model, keyFor(model))
      if (refusal === undefined) await choice.write(model)
      return refusal
    },

    async saveKey(pasted) {
      const key = pasted.trim()
      const provider = providerFromApiKeyPrefix(key)
      if (!isKeyProvider(provider)) {
        return {
          code: 'not_a_key',
          message:
            'This does not look like a key from OpenRouter, OpenAI or Anthropic. Copy it again from their site.',
        }
      }
      let model = modelsOf(provider).at(0)?.id
      if (model === undefined) throw new Error(`No model is known for ${provider}.`)
      let refusal = await refusalOf(model, key)
      if (refusal?.code === 'no_credit' && provider === 'openrouter') {
        model = OPENROUTER_FREE
        refusal = await refusalOf(model, key)
      }
      if (refusal !== undefined) return refusal
      loginWithApiKey(key, keyStore, { provider, overwrite: true })
      process.env[KEY_VARIABLES[provider]] = key
      state.keyRead = true
      await choice.write(model)
      return undefined
    },

    async startChatGptSignIn() {
      stopChatGptSignIn()
      const signIn: SignIn = { stop: new AbortController() }
      state.signIn = signIn
      await signInToChatGpt(signIn, async () => {
        await choice.write(CHATGPT_DEFAULT)
        delete state.signIn
      })
    },

    stopChatGptSignIn,

    keyFor(model) {
      readSavedKey()
      return keyFor(model)
    },

    confinedAccess(model) {
      readSavedKey()
      return confinedAccessTo(model, {
        keyOf,
        chatGptToken,
        chatGptAccount: () => chatGptSignIn()?.account_id ?? '',
      })
    },
  }
}
