import type { OutboundAttachment } from 'loopzero-gateway'
import { createImageGenerateTool } from 'loopzero-agents/tools'
import { generateImage, type CustomTool } from 'loopzero-sdk'

import { LoopClawConfigError } from '../control-plane/errors.js'

/** Where `image_generate` gets its images: an OpenAI-compatible `/images/generations` endpoint. */
export interface ImageSettings {
  /** The model id the endpoint is asked for, without the provider prefix. */
  readonly model: string
  /** Absent for OpenAI's own endpoint. */
  readonly baseUrl?: string
  readonly apiKey: string
}

type Env = Readonly<Record<string, string | undefined>>

/** The providers `LOOPCLAW_IMAGE_MODEL` may name, each with its endpoint and the variables its key is read from, in order. */
const IMAGE_PROVIDERS: Readonly<Record<string, { readonly baseUrl?: string; readonly keys: readonly string[] }>> = {
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', keys: ['OPENROUTER_API_KEY', 'LOOPZERO_API_KEY'] },
  openai: { keys: ['OPENAI_API_KEY'] },
}

/**
 * `LOOPCLAW_IMAGE_MODEL=<provider>/<model>` (OC-64): unset leaves image generation off. The
 * provider is `openrouter` or `openai`, and the start refuses any other, or one whose key is
 * missing, naming the variable and never a value. `LOOPCLAW_IMAGE_BASE_URL` replaces the endpoint.
 */
export function readImageSettings(env: Env): ImageSettings | undefined {
  const value = env.LOOPCLAW_IMAGE_MODEL?.trim() ?? ''
  if (value === '') return undefined
  const slash = value.indexOf('/')
  const provider = IMAGE_PROVIDERS[slash > 0 ? value.slice(0, slash) : '']
  const model = value.slice(slash + 1)
  if (provider === undefined || model === '') {
    throw new LoopClawConfigError(`LOOPCLAW_IMAGE_MODEL must be <provider>/<model>, with the provider one of ${Object.keys(IMAGE_PROVIDERS).join(', ')}`, {
      variable: 'LOOPCLAW_IMAGE_MODEL',
    })
  }
  const keyName = provider.keys.find((name) => (env[name]?.trim() ?? '') !== '')
  if (keyName === undefined) {
    throw new LoopClawConfigError(`LOOPCLAW_IMAGE_MODEL needs ${provider.keys.join(' or ')} for its provider`, { variable: provider.keys[0]! })
  }
  // LOOPCLAW_IMAGE_BASE_URL points the same request at another OpenAI-compatible endpoint, such as a gateway of your own.
  const baseUrl = env.LOOPCLAW_IMAGE_BASE_URL?.trim() || provider.baseUrl
  return { model, apiKey: env[keyName]!.trim(), ...(baseUrl === undefined ? {} : { baseUrl }) }
}

/** The image types a chat platform is handed; the tool itself refuses the others. */
const SENDABLE = new Set(['image/png', 'image/jpeg', 'image/webp'])

/**
 * `image_generate` over the configured endpoint, writing under `<projectRoot>/images`. `onImage`
 * is handed each image as it comes back, so the turn's reply can carry it to the chat.
 */
export function imageGenerateTool(
  settings: ImageSettings,
  projectRoot: string,
  onImage: (image: OutboundAttachment) => void = () => undefined,
  fetchImpl?: typeof fetch,
): CustomTool {
  return createImageGenerateTool({
    projectRoot,
    generate: async (prompt) => {
      const made = await generateImage({
        prompt,
        model: settings.model,
        apiKey: settings.apiKey,
        ...(settings.baseUrl === undefined ? {} : { baseUrl: settings.baseUrl }),
        ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
      })
      if (SENDABLE.has(made.mimeType) && made.image.byteLength > 0) onImage({ kind: 'image', mediaType: made.mimeType, data: made.image })
      return made
    },
  })
}

/** Images made during a session's turn, held until its next reply takes them. */
export class ImageOutbox {
  private readonly held = new Map<string, OutboundAttachment[]>()

  add(session: string, image: OutboundAttachment): void {
    this.held.set(session, [...(this.held.get(session) ?? []), image])
  }

  /** The images waiting for `session`, which then holds none. */
  take(session: string): OutboundAttachment[] {
    const waiting = this.held.get(session) ?? []
    this.held.delete(session)
    return waiting
  }
}
