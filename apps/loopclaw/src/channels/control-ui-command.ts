import { commandHook } from 'loopzero-gateway'
import type { ChatCommand, GatewayHook, MessageEvent } from 'loopzero-gateway'
import { type MiniAppLaunchTickets, miniAppLaunchUrl } from 'loopzero-host/browser-access'

/** What `/help` says about the command this hook answers. */
export const CONTROL_UI_DESCRIPTION: Pick<ChatCommand, 'name' | 'usage' | 'description'> = {
  name: 'controlui',
  usage: '/controlui',
  description: 'open the panel inside Telegram (owner only, direct message)',
}

/** The Mini App `/controlui` opens: its HTTPS page and the tickets that bind a launch to its sender. */
export interface ControlUiMiniApp {
  /** The Mini App page, `LOOPCLAW_TELEGRAM_MINI_APP_URL`; checked as HTTPS at start. */
  readonly url: string
  readonly launchTickets: Pick<MiniAppLaunchTickets, 'issue'>
}

export interface ControlUiCommandOptions {
  /** Absent while `LOOPCLAW_TELEGRAM_MINI_APP_URL` is unset: `/controlui` says how to set it. */
  readonly miniApp: ControlUiMiniApp | undefined
  /**
   * Whether `telegram:<userId>` is an owner. Called only with a numeric id, so an owner list entry
   * that is a username or a wildcard never opens the panel.
   */
  readonly isOwner: (userId: string) => boolean
}

/** The text of the button that opens the Mini App, here and on the menu button. */
export const OPEN_LABEL = 'Open LoopClaw'

export const CONTROL_UI_REPLIES = {
  notTelegram: '/controlui opens the panel inside Telegram. Send it to the Telegram bot in a direct message.',
  notDirect: 'Open this in a direct message with the bot.',
  noUrl:
    'The panel needs a public HTTPS address: set LOOPCLAW_TELEGRAM_MINI_APP_URL to https://<your host>/webchat/telegram and restart LoopClaw.',
  open: `Tap the ${OPEN_LABEL} menu button next to the message box to open the panel.`,
} as const

/** The refusal for a sender who is not an owner, naming the numeric id to add. */
export function restrictedReply(userId: string): string {
  const who = /^\d+$/.test(userId) ? `telegram:${userId}` : 'your numeric Telegram user id'
  return `Restricted to the bot owner. To open the panel, add ${who} to LOOPCLAW_OWNERS and restart LoopClaw. Usernames do not count.`
}

/** What `/controlui` decided for one message: a refusal to say, or the launch URL to open. */
export type ControlUiDecision =
  | { readonly outcome: 'refused'; readonly message: string }
  | { readonly outcome: 'open'; readonly launchUrl: string }

/**
 * The policy of `/controlui` (OC-153), apart from how the answer is sent: Telegram only, a direct
 * message only (Telegram shows a Mini App button only there), an owner named by numeric id only,
 * and an HTTPS Mini App URL. For an owner it issues a one-use launch ticket bound to that id and
 * returns the URL carrying it.
 */
export function decideControlUi(event: MessageEvent, options: ControlUiCommandOptions): ControlUiDecision {
  const refused = (message: string): ControlUiDecision => ({ outcome: 'refused', message })
  if (event.platform !== 'telegram') return refused(CONTROL_UI_REPLIES.notTelegram)
  if (event.channel.type !== 'dm') return refused(CONTROL_UI_REPLIES.notDirect)
  const userId = event.sender.id
  if (!/^\d+$/.test(userId) || !options.isOwner(userId)) return refused(restrictedReply(userId))
  if (options.miniApp === undefined) return refused(CONTROL_UI_REPLIES.noUrl)
  const { ticket } = options.miniApp.launchTickets.issue(userId)
  return { outcome: 'open', launchUrl: miniAppLaunchUrl(options.miniApp.url, ticket) }
}

/**
 * `/controlui` as a chat command, the way OpenClaw opens its Control UI inside Telegram. Every
 * `/controlui` is answered here and never reaches the model.
 */
export function createControlUiCommandHook(options: ControlUiCommandOptions): GatewayHook {
  const command: ChatCommand = {
    ...CONTROL_UI_DESCRIPTION,
    arg: 'none',
    run: (event) => {
      const decision = decideControlUi(event, options)
      if (decision.outcome === 'refused') return { block: true, message: decision.message }
      // The installed loopzero-gateway (0.1.x) cannot send a button, so the owner is pointed at the
      // menu button. Once loopzero-gateway >= 0.2.0 is installed (getloopscale/loopzero-gateways#4),
      // the next line becomes:
      // return { block: true, message: 'Open the panel.', buttons: [[{ label: OPEN_LABEL, action: { kind: 'web_app', url: decision.launchUrl } }]] }
      return { block: true, message: CONTROL_UI_REPLIES.open }
    },
  }
  return commandHook([command], { name: 'loopclaw-control-ui-command', helpCommand: false })
}
