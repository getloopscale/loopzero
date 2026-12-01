import { commandHook } from 'loopzero-gateway'
import type { ChatCommand, GatewayHook, MessageEvent } from 'loopzero-gateway'
import type { BrowserPairing } from 'loopzero-host/browser-access'

/** What `/help` says about the command this hook answers. */
export const PAIR_DESCRIPTION: Pick<ChatCommand, 'name' | 'usage' | 'description'> = {
  name: 'pair',
  usage: '/pair <code>',
  description: 'let the browser showing this code into WebChat (owner only, direct message)',
}

export interface PairCommandOptions {
  /** The browser pairing; absent: `/pair` says pairing is off. */
  readonly pairing: Pick<BrowserPairing, 'approve'> | undefined
  readonly isOwner: (event: MessageEvent) => boolean
}

const OWNER_ONLY = 'Only an owner can pair a browser, in a direct message.'
const USAGE = 'Use /pair <code>, with the code the browser shows.'
const OFF = 'Browser pairing is off (LOOPCLAW_BROWSER_PAIRING=on turns it on).'
const REFUSED = {
  unknown_code: 'No browser is waiting with that code.',
  expired: 'That code expired; ask the browser for a new one.',
  already_used: 'That code was already approved.',
  rate_limited: 'Too many wrong codes; wait a minute and try again.',
} as const

/**
 * `/pair <code>` (OC-129): an owner, in a direct message, approves the browser that shows the code.
 * The browser then gets a session of its own; the master token never leaves the server. Every
 * `/pair` is answered here and never reaches the model; the code is never echoed back.
 */
export function createPairCommandHook(options: PairCommandOptions): GatewayHook {
  const command: ChatCommand = {
    ...PAIR_DESCRIPTION,
    arg: 'optional',
    run: (event, arg) => {
      if (event.channel.type !== 'dm' || !options.isOwner(event)) return { block: true, message: OWNER_ONLY }
      if (options.pairing === undefined) return { block: true, message: OFF }
      if (arg.trim() === '') return { block: true, message: USAGE }
      const result = options.pairing.approve(arg)
      return {
        block: true,
        message: result.ok ? `Paired ${result.label}. It can open WebChat now.` : REFUSED[result.reason],
      }
    },
  }
  return commandHook([command], { name: 'loopclaw-pair-command', helpCommand: false })
}
