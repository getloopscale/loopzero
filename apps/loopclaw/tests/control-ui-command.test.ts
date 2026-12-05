/**
 * `/controlui` (OC-153): the panel as a Telegram Mini App. Its policy (Telegram, direct message,
 * owner by numeric id, HTTPS URL) and the one-use launch ticket it binds to the sender.
 */
import type { MessageEvent } from 'loopzero-gateway'
import { createMiniAppLaunchTickets } from 'loopzero-host/browser-access'
import { describe, expect, it } from 'vitest'

import {
  CONTROL_UI_REPLIES,
  type ControlUiCommandOptions,
  createControlUiCommandHook,
  decideControlUi,
  OPEN_LABEL,
} from '../src/channels/control-ui-command.js'
import { messageEvent } from './fakes.js'

const OWNER = '4242'
const MINI_APP_URL = 'https://claw.example.test/webchat/telegram'

function options(overrides: Partial<ControlUiCommandOptions> = {}) {
  const launchTickets = createMiniAppLaunchTickets()
  return {
    launchTickets,
    options: {
      miniApp: { url: MINI_APP_URL, launchTickets },
      isOwner: (userId: string) => userId === OWNER,
      ...overrides,
    } satisfies ControlUiCommandOptions,
  }
}

const inGroup = (event: MessageEvent): MessageEvent => ({ ...event, channel: { ...event.channel, type: 'group' } }) as MessageEvent

describe('decideControlUi', () => {
  it('opens for an owner in a direct message, with a launch ticket bound to that owner', () => {
    const { options: opts, launchTickets } = options()
    const decision = decideControlUi(messageEvent('telegram', '/controlui', OWNER), opts)
    expect(decision.outcome).toBe('open')
    const url = new URL(decision.outcome === 'open' ? decision.launchUrl : '')
    expect(`${url.origin}${url.pathname}`).toBe(MINI_APP_URL)
    const ticket = new URLSearchParams(url.hash.slice(1)).get('launchTicket') ?? ''
    expect(launchTickets.consume(ticket, '7')).toBe('wrong_user')
  })

  it('binds the ticket so the owner can spend it once', () => {
    const { options: opts, launchTickets } = options()
    const decision = decideControlUi(messageEvent('telegram', '/controlui', OWNER), opts)
    const ticket = new URLSearchParams(new URL(decision.outcome === 'open' ? decision.launchUrl : '').hash.slice(1)).get('launchTicket') ?? ''
    expect(launchTickets.consume(ticket, OWNER)).toBe('ok')
    expect(launchTickets.consume(ticket, OWNER)).toBe('unknown')
  })

  it('refuses a group chat, since Telegram shows a Mini App button only in a private chat', () => {
    const decision = decideControlUi(inGroup(messageEvent('telegram', '/controlui', OWNER)), options().options)
    expect(decision).toEqual({ outcome: 'refused', message: CONTROL_UI_REPLIES.notDirect })
  })

  it('refuses another platform, pointing at the Telegram bot', () => {
    const decision = decideControlUi(messageEvent('discord', '/controlui', OWNER), options().options)
    expect(decision).toEqual({ outcome: 'refused', message: CONTROL_UI_REPLIES.notTelegram })
  })

  it('refuses a sender who is not an owner, naming their numeric id to add', () => {
    const decision = decideControlUi(messageEvent('telegram', '/controlui', '777'), options().options)
    expect(decision).toEqual({
      outcome: 'refused',
      message:
        'Restricted to the bot owner. To open the panel, add telegram:777 to LOOPCLAW_OWNERS and restart LoopClaw. Usernames do not count.',
    })
  })

  it('never asks the owner list about an id that is not numeric', () => {
    const asked: string[] = []
    const { options: base } = options()
    const decision = decideControlUi(messageEvent('telegram', '/controlui', '@owner'), {
      ...base,
      isOwner: (userId) => {
        asked.push(userId)
        return true
      },
    })
    expect(asked).toEqual([])
    expect(decision.outcome).toBe('refused')
  })

  it('tells the owner how to set the HTTPS URL when the Mini App is off', () => {
    const decision = decideControlUi(messageEvent('telegram', '/controlui', OWNER), options({ miniApp: undefined }).options)
    expect(decision).toEqual({ outcome: 'refused', message: CONTROL_UI_REPLIES.noUrl })
  })
})

describe('the /controlui command hook', () => {
  it('answers an owner with a web_app button carrying the launch URL and blocks the message from the model', async () => {
    const hook = createControlUiCommandHook(options().options)
    const decision = await hook.pre_inbound?.({ event: messageEvent('telegram', '/controlui', OWNER) })
    expect(decision).toMatchObject({ block: true, message: CONTROL_UI_REPLIES.open })
    const button = decision?.buttons?.[0]?.[0]
    expect(decision?.buttons).toHaveLength(1)
    expect(button?.label).toBe(OPEN_LABEL)
    expect(button?.action.kind).toBe('web_app')
    const url = new URL(button?.action.kind === 'web_app' ? button.action.url : '')
    expect(url.origin + url.pathname).toBe(MINI_APP_URL)
    expect(new URLSearchParams(url.hash.slice(1)).get('launchTicket')).toMatch(/\S/)
  })

  it('answers a refusal with its message', async () => {
    const hook = createControlUiCommandHook(options().options)
    const decision = await hook.pre_inbound?.({ event: inGroup(messageEvent('telegram', '/controlui', OWNER)) })
    expect(decision).toEqual({ block: true, message: CONTROL_UI_REPLIES.notDirect })
  })

  it('leaves every other message alone', async () => {
    const hook = createControlUiCommandHook(options().options)
    expect(await hook.pre_inbound?.({ event: messageEvent('telegram', 'hello', OWNER) })).toBeUndefined()
  })
})
