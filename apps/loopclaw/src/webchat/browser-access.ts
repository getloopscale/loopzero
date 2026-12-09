import { join } from 'node:path'

import {
  assertMiniAppUrl,
  type BrowserAccess,
  BrowserAccessError,
  type BrowserPairing,
  createBrowserAccess,
  createBrowserPairing,
  createMiniAppLaunchTickets,
  createSignInLinks,
  createTelegramMiniAppSignIn,
  type MiniAppLaunchTickets,
  openBrowserSessionStore,
  setTelegramMenuButton,
} from 'loopzero-host/browser-access'
import { peerAddress } from 'loopzero-http/runtime/node'

import { type AuthorizationPolicy, isPolicyOwner } from '../authorization/policy.js'
import { describeError, LoopClawConfigError } from '../control-plane/errors.js'
import type { CityLookup } from '../control-plane/geo-city.js'
import { WEBCHAT_ROUTE } from './paths.js'

type Env = Readonly<Record<string, string | undefined>>

/** The Mini App page's path: what `LOOPCLAW_TELEGRAM_MINI_APP_URL` must point at, behind HTTPS. */
export const MINI_APP_PATH = `${WEBCHAT_ROUTE}/telegram`

/** Where the sessions of paired browsers and Mini Apps are kept, in the state directory. */
export const BROWSER_SESSIONS_FILE = 'browser-sessions.json'

/** The UI kit's tokens the page is drawn with, and the Telegram theme colour each takes in a Mini App. */
const KIT_THEME = {
  '--background': 'bg_color',
  '--foreground': 'text_color',
  '--card': 'secondary_bg_color',
  '--muted-foreground': 'hint_color',
  '--border': 'section_separator_color',
  '--primary': 'button_color',
  '--primary-foreground': 'button_text_color',
} as const

/** What browser access LoopClaw runs with: the routes, the pairing an owner approves, the Mini App. */
export interface LoopClawBrowserAccess {
  readonly access: BrowserAccess
  /** Present with `LOOPCLAW_BROWSER_PAIRING=on`: what `/pair <code>` and `loopclaw browsers approve` approve. */
  readonly pairing: BrowserPairing | undefined
  /**
   * Present with `LOOPCLAW_TELEGRAM_MINI_APP_URL`: where the menu button points, whose chats get it,
   * and the one-use tickets `/controlui` binds a launch link to its sender with (OC-153).
   */
  readonly miniApp:
    | {
        readonly url: string
        readonly botToken: string
        readonly ownerIds: readonly string[]
        readonly launchTickets: MiniAppLaunchTickets
      }
    | undefined
}

function pairingSwitch(env: Env): boolean {
  const value = (env.LOOPCLAW_BROWSER_PAIRING ?? '').trim()
  if (value === '' || value === 'off') return false
  if (value === 'on') return true
  throw new LoopClawConfigError('LOOPCLAW_BROWSER_PAIRING must be on or off', { variable: 'LOOPCLAW_BROWSER_PAIRING' })
}

function miniAppUrl(env: Env): string | undefined {
  const value = (env.LOOPCLAW_TELEGRAM_MINI_APP_URL ?? '').trim()
  if (value === '') return undefined
  let url: URL
  try {
    url = assertMiniAppUrl(value)
  } catch (error) {
    throw new LoopClawConfigError(`LOOPCLAW_TELEGRAM_MINI_APP_URL: ${describeError(error)}`, { variable: 'LOOPCLAW_TELEGRAM_MINI_APP_URL' })
  }
  if (url.pathname !== MINI_APP_PATH) {
    throw new LoopClawConfigError(`LOOPCLAW_TELEGRAM_MINI_APP_URL must point at ${MINI_APP_PATH} on the public HTTPS origin`, {
      variable: 'LOOPCLAW_TELEGRAM_MINI_APP_URL',
    })
  }
  return url.toString()
}

/** Which surfaces the instance runs with, as browser access depends on them. */
export interface BrowserAccessSurfaces {
  /** WebChat is on (`LOOPCLAW_WEBCHAT_TOKEN` or its token file). */
  readonly webchat: boolean
  /** A control token is set, so `loopclaw open` can mint a sign-in link on `/control/browsers/link`. */
  readonly control: boolean
}

/**
 * Browser access (OC-129, OC-153, getloopscale/loopzero#60). One-use sign-in links (`loopclaw open`)
 * are on whenever WebChat, a control token and a state directory are, which is what onboard writes.
 * `LOOPCLAW_BROWSER_PAIRING=on` adds pairing by code and `LOOPCLAW_TELEGRAM_MINI_APP_URL` the Mini
 * App; either needs WebChat on and a state directory for the session file, and the Mini App also
 * needs `LOOPCLAW_TELEGRAM_TOKEN` and at least one `telegram:` owner, the only users it lets in.
 * `undefined` when none of the three is on. Read at start, so a bad value refuses it.
 */
export function openBrowserAccess(
  env: Env,
  policy: AuthorizationPolicy,
  surfaces: BrowserAccessSurfaces,
  /** The city of a client address (`LOOPCLAW_GEOIP_DB`), shown in a pairing browser's label (OC-152). */
  cityOf?: CityLookup,
): LoopClawBrowserAccess | undefined {
  const webchatOn = surfaces.webchat
  const pairingOn = pairingSwitch(env)
  const url = miniAppUrl(env)
  const linksOn = webchatOn && surfaces.control && policy.stateDir !== undefined
  if (!pairingOn && url === undefined && !linksOn) return undefined
  const variable = pairingOn ? 'LOOPCLAW_BROWSER_PAIRING' : 'LOOPCLAW_TELEGRAM_MINI_APP_URL'
  if (!webchatOn) throw new LoopClawConfigError(`${variable} needs WebChat on: set LOOPCLAW_WEBCHAT_TOKEN`, { variable: 'LOOPCLAW_WEBCHAT_TOKEN' })
  // Unreachable with sign-in links alone, which need the state directory to be on at all.
  if (policy.stateDir === undefined) {
    throw new LoopClawConfigError(`${variable} needs LOOPCLAW_STATE_DIR to keep the browser sessions`, { variable: 'LOOPCLAW_STATE_DIR' })
  }
  let sessions
  try {
    sessions = openBrowserSessionStore({ file: join(policy.stateDir, BROWSER_SESSIONS_FILE) })
  } catch (error) {
    if (!(error instanceof BrowserAccessError)) throw error
    throw new LoopClawConfigError(error.message, { variable: 'LOOPCLAW_STATE_DIR' })
  }
  const pairing = pairingOn ? createBrowserPairing({ sessions }) : undefined
  let miniApp: LoopClawBrowserAccess['miniApp']
  if (url !== undefined) {
    const botToken = (env.LOOPCLAW_TELEGRAM_TOKEN ?? '').trim()
    if (botToken === '') throw new LoopClawConfigError('LOOPCLAW_TELEGRAM_MINI_APP_URL needs LOOPCLAW_TELEGRAM_TOKEN', { variable: 'LOOPCLAW_TELEGRAM_TOKEN' })
    const ownerIds = [...policy.owners].filter((key) => key.startsWith('telegram:')).map((key) => key.slice('telegram:'.length))
    if (ownerIds.length === 0) {
      throw new LoopClawConfigError('LOOPCLAW_TELEGRAM_MINI_APP_URL needs a telegram:<user id> entry in LOOPCLAW_OWNERS', { variable: 'LOOPCLAW_OWNERS' })
    }
    miniApp = { url, botToken, ownerIds, launchTickets: createMiniAppLaunchTickets() }
  }
  let telegram
  try {
    telegram =
      miniApp === undefined
        ? undefined
        : createTelegramMiniAppSignIn({
            botToken: miniApp.botToken,
            sessions,
            launchTickets: miniApp.launchTickets,
            isOwner: (userId) => isPolicyOwner(policy, 'telegram', userId),
          })
  } catch (error) {
    if (!(error instanceof BrowserAccessError)) throw error
    throw new LoopClawConfigError(`LOOPCLAW_TELEGRAM_TOKEN: ${error.message}`, { variable: 'LOOPCLAW_TELEGRAM_TOKEN' })
  }
  const access = createBrowserAccess({
    basePath: WEBCHAT_ROUTE,
    cookieName: 'loopclaw_session',
    sessions,
    ...(cityOf === undefined ? {} : { placeOf: (request: Request) => cityOf(peerAddress(request)) }),
    // The Mini App sign-in is rate limited per client address (OC-153).
    clientAddressOf: peerAddress,
    ...(pairing === undefined ? {} : { pairing }),
    ...(linksOn ? { signInLinks: createSignInLinks({ sessions }) } : {}),
    ...(telegram === undefined
      ? {}
      : {
          telegram,
          miniAppPage: {
            title: 'LoopClaw',
            appScript: `${WEBCHAT_ROUTE}/assets/app.js`,
            stylesheets: [`${WEBCHAT_ROUTE}/assets/app.css`],
            bodyHtml: '<div id="root"></div>',
            theme: KIT_THEME,
            // The UI kit's components set inline styles, as on `/webchat` itself.
            inlineStyles: true,
          },
        }),
  })
  return { access, pairing, miniApp }
}

/**
 * Point the bot's menu button at the Mini App in each owner's private chat with the bot, so only an
 * owner sees it. A refusal is reported on `write` and the start goes on: the page still works from
 * a link, and the line says what Telegram answered.
 */
export async function setMiniAppMenuButtons(
  miniApp: NonNullable<LoopClawBrowserAccess['miniApp']>,
  write: (line: string) => void,
  fetcher?: typeof fetch,
): Promise<void> {
  let set = 0
  for (const chatId of miniApp.ownerIds) {
    try {
      await setTelegramMenuButton({ botToken: miniApp.botToken, url: miniApp.url, text: 'Open LoopClaw', chatId, ...(fetcher === undefined ? {} : { fetch: fetcher }) })
      set += 1
    } catch (error) {
      if (!(error instanceof BrowserAccessError)) throw error
      write(`loopclaw: telegram mini app: the menu button of an owner's chat was not set: ${error.message}`)
    }
  }
  write(`loopclaw: telegram mini app menu button set in ${set} of ${miniApp.ownerIds.length} owner chat(s)`)
}
