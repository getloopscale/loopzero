import type { MessageEvent } from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import { createPairCommandHook } from '../src/channels/pair-command.js'
import { messageEvent } from './fakes.js'

/** A pairing that approves one code and refuses every other as unknown. */
function pairingFor(code: string) {
  const approved: string[] = []
  return {
    approved,
    approve: (typed: string) => {
      approved.push(typed)
      return typed === code ? ({ ok: true, label: 'Firefox on Linux' } as const) : ({ ok: false, reason: 'unknown_code' } as const)
    },
  }
}

const decide = (hook: ReturnType<typeof createPairCommandHook>, event: MessageEvent) =>
  hook.pre_inbound?.({ event } as never)

const OWNER = 'owner-1'
const isOwner = (event: MessageEvent): boolean => event.sender.id === OWNER

describe('/pair <code>', () => {
  it('approves the code for an owner in a direct message, without echoing it', async () => {
    const pairing = pairingFor('ABCD-EFGH')
    const decision = await decide(createPairCommandHook({ pairing, isOwner }), messageEvent('telegram', '/pair ABCD-EFGH', OWNER))
    expect(decision).toEqual({ block: true, message: 'Paired Firefox on Linux. It can open WebChat now.' })
    expect(pairing.approved).toEqual(['ABCD-EFGH'])
  })

  it('refuses a sender who is not an owner, without trying the code', async () => {
    const pairing = pairingFor('ABCD-EFGH')
    const decision = await decide(createPairCommandHook({ pairing, isOwner }), messageEvent('telegram', '/pair ABCD-EFGH', 'stranger'))
    expect(decision).toEqual({ block: true, message: 'Only an owner can pair a browser, in a direct message.' })
    expect(pairing.approved).toEqual([])
  })

  it('refuses an owner in a group, where others would see the code', async () => {
    const pairing = pairingFor('ABCD-EFGH')
    const base = messageEvent('telegram', '/pair ABCD-EFGH', OWNER)
    const inGroup = { ...base, channel: { ...base.channel, type: 'group' } } as MessageEvent
    expect((await decide(createPairCommandHook({ pairing, isOwner }), inGroup))?.message).toBe('Only an owner can pair a browser, in a direct message.')
    expect(pairing.approved).toEqual([])
  })

  it('says a wrong code is unknown', async () => {
    const decision = await decide(createPairCommandHook({ pairing: pairingFor('ABCD-EFGH'), isOwner }), messageEvent('telegram', '/pair WXYZ-2345', OWNER))
    expect(decision).toEqual({ block: true, message: 'No browser is waiting with that code.' })
  })

  it('says pairing is off when it is not configured', async () => {
    const decision = await decide(createPairCommandHook({ pairing: undefined, isOwner }), messageEvent('telegram', '/pair ABCD-EFGH', OWNER))
    expect(decision?.message).toContain('LOOPCLAW_BROWSER_PAIRING=on')
  })

  it('answers /pair with no code with its usage', async () => {
    const decision = await decide(createPairCommandHook({ pairing: pairingFor('X'), isOwner }), messageEvent('telegram', '/pair', OWNER))
    expect(decision).toEqual({ block: true, message: 'Use /pair <code>, with the code the browser shows.' })
  })
})
