/**
 * `infer` capabilities over `loopzero-sdk`: one model turn, embeddings, one generated image and a web
 * search. Each reads its flags, checks its credential before any request, and maps what the SDK
 * reports onto `InferErrorCode`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'

import {
  Agent,
  BUILTIN_TOOL_NAMES,
  generateImage,
  type AgentOptions,
  type RunResult,
} from 'loopzero-sdk'
import {
  geminiMemoryEmbeddingProviderAdapter,
  mistralMemoryEmbeddingProviderAdapter,
  openAiMemoryEmbeddingProviderAdapter,
  openRouterMemoryEmbeddingProviderAdapter,
  voyageMemoryEmbeddingProviderAdapter,
} from 'loopzero-sdk/internal/memory-adapters'

import {
  type InferArgs,
  type InferCapability,
  InferError,
  optionalFlag,
  rejectUnknownFlags,
  requiredFlag,
} from './infer-envelope.js'

/** A model's key, or the name of the variable that should hold it. */
export type InferCredential = { readonly apiKey: string } | { readonly missing: string }

/** The provider of `provider/model` (`openrouter` for `openrouter/google/gemini-2.5-flash-lite`). */
const providerOf = (model: string): string => model.split('/')[0] ?? model

function keyOrThrow(credential: InferCredential, what: string): string {
  if ('missing' in credential)
    throw new InferError(
      'missing_credential',
      `${what} needs ${credential.missing}, which is not set`,
    )
  return credential.apiKey
}

export interface ModelRunCapabilityOptions {
  /** The model when `--model` is absent. */
  readonly defaultModel?: string
  /** The key for a model, or the variable that should hold it. */
  readonly credentialFor: (model: string) => InferCredential
  /** Test seam: the SDK's one-shot `Agent.prompt`. */
  readonly prompt?: (message: string, options: AgentOptions) => Promise<RunResult>
}

/**
 * `model run --prompt <text> [--model <provider/model>] [--system <text>]`: one turn, no tools, in
 * a scratch directory that is removed afterwards, so nothing is written where the command runs.
 * Outputs `[{ text }]`.
 */
export function modelRunCapability(options: ModelRunCapabilityOptions): InferCapability {
  const prompt = options.prompt ?? ((message, agentOptions) => Agent.prompt(message, agentOptions))
  return {
    id: 'model.run',
    description: 'one text turn of a model, with no tools',
    usage: '--prompt <text> [--model <provider/model>] [--system <text>]',
    async run(args: InferArgs) {
      rejectUnknownFlags(args, ['prompt', 'model', 'system'])
      const message = requiredFlag(args, 'prompt')
      const model = optionalFlag(args, 'model') ?? options.defaultModel
      if (model === undefined || model.trim() === '')
        throw new InferError(
          'invalid_input',
          '--model is required (no default model is configured)',
        )
      const apiKey = keyOrThrow(options.credentialFor(model), `model ${model}`)
      const system = optionalFlag(args, 'system')
      const scratch = mkdtempSync(join(tmpdir(), 'loopzero-infer-'))
      let result: RunResult
      try {
        result = await prompt(message, {
          model,
          apiKey,
          withheldBuiltinTools: [...BUILTIN_TOOL_NAMES],
          local: { cwd: scratch },
          ...(system === undefined ? {} : { systemPrompt: system }),
        })
      } catch (error) {
        throw new InferError(
          'provider_failed',
          `model ${model}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      } finally {
        rmSync(scratch, { recursive: true, force: true })
      }
      if (result.status !== 'finished')
        throw new InferError(
          'provider_failed',
          `model ${model}: ${result.error?.message ?? 'the run ended ' + result.status}`,
        )
      const text = result.result ?? ''
      if (text.trim() === '')
        throw new InferError('empty_output', `model ${model} answered with no text`)
      return {
        provider: providerOf(model),
        model,
        outputs: [{ text }],
        ...(result.usage === undefined
          ? {}
          : {
              usage: {
                inputTokens: result.usage.inputTokens,
                outputTokens: result.usage.outputTokens,
                totalTokens: result.usage.totalTokens,
              },
            }),
      }
    },
  }
}

/** What `embedding create` needs of an embedding provider: the shape of the SDK's adapters. */
export interface EmbeddingProvider {
  readonly id: string
  readonly defaultModel: string
  create(options: { model?: string; apiKey?: string }): Promise<{
    readonly model: string
    readonly dimension: number
    embed(texts: readonly string[]): Promise<number[][]>
  }>
}

/** The SDK's embedding providers `embedding create` offers by default, by name. */
export const SDK_EMBEDDING_PROVIDERS: Readonly<Record<string, EmbeddingProvider>> = {
  openrouter: openRouterMemoryEmbeddingProviderAdapter,
  openai: openAiMemoryEmbeddingProviderAdapter,
  gemini: geminiMemoryEmbeddingProviderAdapter,
  mistral: mistralMemoryEmbeddingProviderAdapter,
  voyage: voyageMemoryEmbeddingProviderAdapter,
}

export interface EmbeddingCreateCapabilityOptions {
  /** The provider when `--provider` is absent. */
  readonly defaultProvider: string
  /** Default: `SDK_EMBEDDING_PROVIDERS`. */
  readonly providers?: Readonly<Record<string, EmbeddingProvider>>
  /** The key for a provider, or the variable that should hold it. */
  readonly credentialFor: (provider: string) => InferCredential
}

const MAX_EMBED_TEXTS = 64
const MAX_EMBED_CHARS = 32_768

/** The SDK's own refusal codes, read without depending on its error classes. */
const sdkCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code

/**
 * `embedding create --text <text> [--text <text>]... [--provider <name>] [--model <id>]`: one
 * vector per text. Outputs `[{ index, dimension, vector }]`.
 */
export function embeddingCreateCapability(
  options: EmbeddingCreateCapabilityOptions,
): InferCapability {
  const providers = options.providers ?? SDK_EMBEDDING_PROVIDERS
  return {
    id: 'embedding.create',
    description: 'embedding vectors for one or more texts',
    usage: `--text <text> [--text <text>]... [--provider ${Object.keys(providers).join('|')}] [--model <id>]`,
    async run(args: InferArgs) {
      rejectUnknownFlags(args, ['text', 'provider', 'model'])
      const texts = args.flags.get('text') ?? []
      if (texts.length === 0) throw new InferError('invalid_input', '--text is required')
      if (
        texts.length > MAX_EMBED_TEXTS ||
        texts.some((text) => text.length > MAX_EMBED_CHARS || text.trim() === '')
      )
        throw new InferError(
          'invalid_input',
          `--text takes 1 to ${MAX_EMBED_TEXTS} non-blank texts of at most ${MAX_EMBED_CHARS} characters`,
        )
      const name = optionalFlag(args, 'provider') ?? options.defaultProvider
      const provider = Object.hasOwn(providers, name) ? providers[name] : undefined
      if (provider === undefined)
        throw new InferError(
          'invalid_input',
          `--provider must be one of ${Object.keys(providers).join(', ')}`,
        )
      const apiKey = keyOrThrow(options.credentialFor(name), `embedding provider ${name}`)
      const model = optionalFlag(args, 'model')
      let vectors: number[][]
      let runtime: Awaited<ReturnType<EmbeddingProvider['create']>>
      try {
        runtime = await provider.create({ apiKey, ...(model === undefined ? {} : { model }) })
        vectors = await runtime.embed(texts)
      } catch (error) {
        const code = sdkCode(error)
        const message = `embedding provider ${name}: ${error instanceof Error ? error.message : String(error)}`
        if (code === 'embedding_missing_api_key')
          throw new InferError('missing_credential', message, { cause: error })
        if (code === 'embedding_unknown_model')
          throw new InferError('invalid_input', message, { cause: error })
        throw new InferError('provider_failed', message, { cause: error })
      }
      if (vectors.length !== texts.length || vectors.some((vector) => vector.length === 0))
        throw new InferError(
          'empty_output',
          `embedding provider ${name} returned ${vectors.length} vectors for ${texts.length} texts`,
        )
      return {
        provider: name,
        model: runtime.model,
        outputs: vectors.map((vector, index) => ({ index, dimension: vector.length, vector })),
      }
    },
  }
}

/** Where `image generate` sends its request: an OpenAI-compatible `/images/generations` endpoint. */
export interface ImageEndpoint {
  readonly provider: string
  readonly model: string
  readonly apiKey: string
  readonly baseUrl?: string
}

export interface ImageGenerateCapabilityOptions {
  /** The configured endpoint, or the reason image generation is off (what to set). */
  readonly endpoint: ImageEndpoint | { readonly off: string }
  /** Where a relative `--output` is resolved. */
  readonly cwd: string
  /** Test seam: the SDK's `generateImage`. */
  readonly generate?: typeof generateImage
}

/**
 * `image generate --prompt <text> --output <file> [--size <WxH>]`: one image written to a new file
 * (an existing file is never replaced). Outputs `[{ path, mimeType, size }]`.
 */
export function imageGenerateCapability(options: ImageGenerateCapabilityOptions): InferCapability {
  const generate = options.generate ?? generateImage
  return {
    id: 'image.generate',
    description: 'one generated image, written to a new file',
    usage: '--prompt <text> --output <file> [--size <WxH>]',
    async run(args: InferArgs, signal?: AbortSignal) {
      rejectUnknownFlags(args, ['prompt', 'output', 'size'])
      const prompt = requiredFlag(args, 'prompt')
      const output = requiredFlag(args, 'output')
      const size = optionalFlag(args, 'size')
      if (size !== undefined && !/^\d{2,5}x\d{2,5}$/.test(size))
        throw new InferError('invalid_input', '--size must be WIDTHxHEIGHT, such as 1024x1024')
      const { endpoint } = options
      if ('off' in endpoint)
        throw new InferError('missing_credential', `image generation is off: ${endpoint.off}`)
      const path = isAbsolute(output) ? output : resolve(options.cwd, output)
      let made: Awaited<ReturnType<typeof generateImage>>
      try {
        made = await generate({
          prompt,
          model: endpoint.model,
          apiKey: endpoint.apiKey,
          ...(endpoint.baseUrl === undefined ? {} : { baseUrl: endpoint.baseUrl }),
          ...(size === undefined ? {} : { size }),
          ...(signal === undefined ? {} : { signal }),
        })
      } catch (error) {
        throw new InferError(
          'provider_failed',
          `image model ${endpoint.model}: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      if (made.image.byteLength === 0)
        throw new InferError('empty_output', `image model ${endpoint.model} returned no bytes`)
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- the owner's own --output path, on the owner's machine
        writeFileSync(path, made.image, { flag: 'wx' })
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? 'unknown error'
        throw new InferError(
          'invalid_input',
          `cannot write ${path} (${code}); --output must name a new file`,
          { cause: error },
        )
      }
      return {
        provider: endpoint.provider,
        model: endpoint.model,
        outputs: [{ path, mimeType: made.mimeType, size: made.image.byteLength }],
      }
    },
  }
}

/** One search hit, as the SDK's web search adapters return it. */
export interface WebSearchHit {
  readonly title: string
  readonly url: string
  readonly snippet: string
}

export interface WebSearchCapabilityOptions {
  /** The configured search, or the reason search is off (what to set). */
  readonly search:
    | {
        readonly provider: string
        readonly query: (query: string, maxResults: number) => Promise<readonly WebSearchHit[]>
      }
    | { readonly off: string }
}

/** `web search --query <text> [--limit <1-20>]`: outputs `[{ title, url, snippet }]`, at most `limit`. */
export function webSearchCapability(options: WebSearchCapabilityOptions): InferCapability {
  return {
    id: 'web.search',
    description: 'web search results for a query',
    usage: '--query <text> [--limit <1-20>]',
    async run(args: InferArgs) {
      rejectUnknownFlags(args, ['query', 'limit'])
      const query = requiredFlag(args, 'query')
      const limitText = optionalFlag(args, 'limit') ?? '5'
      const limit = Number(limitText)
      if (!Number.isInteger(limit) || limit < 1 || limit > 20)
        throw new InferError('invalid_input', '--limit must be an integer from 1 to 20')
      const { search } = options
      if ('off' in search)
        throw new InferError('missing_credential', `web search is off: ${search.off}`)
      let hits: readonly WebSearchHit[]
      try {
        hits = await search.query(query, limit)
      } catch (error) {
        throw new InferError(
          'provider_failed',
          `web search (${search.provider}): ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        )
      }
      return {
        provider: search.provider,
        outputs: hits.slice(0, limit).map(({ title, url, snippet }) => ({ title, url, snippet })),
      }
    },
  }
}
