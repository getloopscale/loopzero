import type { GatewayHook, MessageEvent } from 'loopzero-gateway'
import { createChannelAccessHook } from 'loopzero-host/channel-access'
import type { ChannelAccessHookOptions, RuntimeAllowedSenders } from 'loopzero-host/channel-access'

import { loopClawSenderTrust } from './policy.js'
import type { AuthorizationPolicy } from './policy.js'

export interface OwnerPolicyHookOptions {
  readonly policy: AuthorizationPolicy
  /** Present only when `LOOPCLAW_STATE_DIR` is set; always under the `pairing` policy. Kept per account. */
  readonly pairing?: ChannelAccessHookOptions['pairing']
  readonly clock?: () => number
  /** True when a bare `/approve` answers an exec waiting in the event's chat, not a pairing: the hook passes it on. */
  readonly execPending?: (event: MessageEvent) => boolean
  /** Where a failure of the hook is reported. Default: standard error. */
  readonly write?: (line: string) => void
  /**
   * Senders an owner allowed at runtime (`/allowlist add`): a `dm` entry is admitted in direct
   * messages only and a `group` entry in groups only, where `LOOPCLAW_ALLOWLIST`'s are admitted in
   * both. Read again whenever its `revision` moves, so a change holds from the next message.
   */
  readonly runtimeAllowed?: RuntimeAllowedSenders
}

/**
 * LoopClaw's `pre_inbound` access hook: the framework's channel access hook over LoopClaw's sender
 * trust, with LoopClaw's reply texts and hook name. An exec waiting in the chat takes the owner's
 * bare `/approve` (B-572).
 */
export function createOwnerPolicyHook(options: OwnerPolicyHookOptions): GatewayHook {
  return createChannelAccessHook({
    policy: options.policy,
    trust: loopClawSenderTrust,
    name: 'loopclaw-owner-policy',
    messages: {
      pairingCode: (code) =>
        `Pairing code: ${code}. Ask the owner to send /approve ${code} in a direct message.`,
      invalidCode: 'That code is not valid or has expired.',
      failedSave: 'The pairing could not be saved.',
      paired: 'Paired.',
      pairingOff: 'Pairing is off: set LOOPCLAW_STATE_DIR to keep pairings.',
    },
    ...(options.pairing === undefined ? {} : { pairing: options.pairing }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.execPending === undefined ? {} : { approvalPending: options.execPending }),
    ...(options.write === undefined ? {} : { write: options.write }),
    ...(options.runtimeAllowed === undefined ? {} : { runtimeAllowed: options.runtimeAllowed }),
  })
}
