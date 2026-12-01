import type { Writable } from 'node:stream'

import {
  createInferRegistry,
  embeddingCreateCapability,
  type InferCredential,
  imageGenerateCapability,
  inferExitCode,
  modelListCapability,
  modelRunCapability,
  webSearchCapability,
} from 'loopzero-host/infer'
import { maskSecrets } from 'loopzero-gateway'

import { loadConfiguration } from '../config-file.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { requireModel } from '../control-plane/settings.js'
import { readImageSettings } from '../tools/image-generation.js'
import { resolveSearch } from '../tools/tool-settings.js'

export interface InferIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly cwd: string
  readonly stdout: Writable
  readonly fetch?: typeof fetch
}

/** The variable each embedding provider's key is read from. */
const EMBEDDING_KEYS: Readonly<Record<string, string>> = {
  openrouter: 'OPENROUTER_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  voyage: 'VOYAGE_API_KEY',
}

const nonBlank = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/** A model's key, resolved the way the start resolves `LOOPCLAW_MODEL`'s. */
function modelCredential(env: NodeJS.ProcessEnv, model: string): InferCredential {
  try {
    return { apiKey: requireModel({ ...env, LOOPCLAW_MODEL: model }).modelKey }
  } catch (error) {
    if (!(error instanceof LoopClawConfigError)) throw error
    return { missing: error.variable ?? 'the model key' }
  }
}

function settingOrOff<T>(read: () => T | undefined, off: string): T | { readonly off: string } {
  try {
    return read() ?? { off }
  } catch (error) {
    if (!(error instanceof LoopClawConfigError)) throw error
    return { off: error.message }
  }
}

/**
 * `loopclaw infer <family> <action> [--flag value]...` (OC-154): headless inference with one JSON
 * envelope on stdout (`loopzero-host/infer`, `version` 1) and exit 0, 1 or 2. The model and keys come
 * from the configuration file, as the start reads them; `--model` picks another model on its own key.
 * Every key value is masked out of the output.
 */
export async function inferCommand(args: readonly string[], io: InferIo): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const fetchImpl = io.fetch ?? fetch
  const registry = createInferRegistry([
    modelRunCapability({
      ...(nonBlank(env.LOOPCLAW_MODEL) === undefined ? {} : { defaultModel: nonBlank(env.LOOPCLAW_MODEL) }),
      credentialFor: (model) => modelCredential(env, model),
    }),
    modelListCapability('openrouter'),
    embeddingCreateCapability({
      defaultProvider: nonBlank(env.LOOPCLAW_EMBEDDING_PROVIDER) ?? 'openrouter',
      credentialFor: (provider) => {
        const variable = EMBEDDING_KEYS[provider] ?? `${provider.toUpperCase()}_API_KEY`
        const apiKey = nonBlank(env[variable])
        return apiKey === undefined ? { missing: variable } : { apiKey }
      },
    }),
    imageGenerateCapability({
      endpoint: settingOrOff(() => {
        const settings = readImageSettings(env)
        if (settings === undefined) return undefined
        const provider = (env.LOOPCLAW_IMAGE_MODEL ?? '').trim().split('/')[0] ?? ''
        return { provider, ...settings }
      }, 'set LOOPCLAW_IMAGE_MODEL to <openrouter|openai>/<model>'),
      cwd: io.cwd,
    }),
    webSearchCapability({
      search: settingOrOff(() => {
        const search = resolveSearch(env, fetchImpl)
        return search.adapter === undefined || search.kind === 'off'
          ? undefined
          : { provider: search.kind, query: search.adapter }
      }, 'set BRAVE_API_KEY, LOOPCLAW_SEARCH or LOOPZERO_SEARCH_API_URL'),
    }),
  ])
  const envelope = await registry.run(args)
  const secrets = Object.entries(env)
    .filter(([name, value]) => /(KEY|TOKEN|SECRET|PASSWORD)/.test(name) && value !== undefined && value.length >= 8)
    .map(([, value]) => value as string)
  io.stdout.write(`${maskSecrets(JSON.stringify(envelope), secrets)}\n`)
  return inferExitCode(envelope)
}
