import type { BasePlatformAdapter, PlatformName } from 'loopzero-gateway'
import { createEventRun } from 'loopzero-gateway-agent'
import { createEmailTrigger as createEmailEventHook } from 'loopzero-host/event-bridge'
import type { EmailTrigger } from 'loopzero-host/event-bridge'

import { leaseFrom } from './event-agent.js'
import type { EventWithAgent } from './event-agent.js'
import type { EmailTriggerSettings } from './trigger-settings.js'

export type { EmailTrigger } from 'loopzero-host/event-bridge'

export interface EmailTriggerOptions {
  readonly settings: EmailTriggerSettings
  readonly adapterFor: (platform: PlatformName) => BasePlatformAdapter | undefined
  /** One request boundary per mail, on a tool-less agent that is disposed when the run ends. */
  readonly withAgent: EventWithAgent
  readonly write: (line: string) => void
  readonly secrets?: readonly string[]
}

/**
 * The first gateway hook (OC-17): an e-mail never reaches the owner policy or the chat session; it
 * runs once on a tool-less agent and the summary goes to `LOOPCLAW_EMAIL_TRIGGER_REPLY_TO`.
 */
export function createLoopClawEmailTrigger(options: EmailTriggerOptions): EmailTrigger {
  const { platform, channelId } = options.settings.replyTo
  return createEmailEventHook({
    createRun: createEventRun,
    agent: leaseFrom(options.withAgent),
    deliverTo: () => ({ adapter: options.adapterFor(platform), channelId }),
    ...(options.settings.instructions === undefined ? {} : { instructions: options.settings.instructions }),
    secrets: options.secrets ?? [],
    write: options.write,
    hookName: 'loopclaw-email-trigger',
  })
}
