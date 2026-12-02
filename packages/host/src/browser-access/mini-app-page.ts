/**
 * The Telegram Mini App shell: a page that loads Telegram's `telegram-web-app.js` (and no other
 * script from elsewhere), signs in with the Mini App's `initData`, takes Telegram's theme and
 * viewport, and only then loads the app's own script.
 */

/** Telegram's script, as "Initializing Mini Apps" (core.telegram.org/bots/webapps) gives it. */
export const TELEGRAM_WEB_APP_SCRIPT = 'https://telegram.org/js/telegram-web-app.js?65'

/** The same script as a CSP source: a path source matches the file, whatever its query. */
const TELEGRAM_SCRIPT_SOURCE = 'https://telegram.org/js/telegram-web-app.js'

/** A Telegram theme parameter name, as `ThemeParams` documents them. */
export type TelegramThemeParam =
  | 'bg_color'
  | 'text_color'
  | 'hint_color'
  | 'link_color'
  | 'button_color'
  | 'button_text_color'
  | 'secondary_bg_color'
  | 'header_bg_color'
  | 'bottom_bar_bg_color'
  | 'accent_text_color'
  | 'section_bg_color'
  | 'section_header_text_color'
  | 'section_separator_color'
  | 'subtitle_text_color'
  | 'destructive_text_color'

export interface MiniAppShellOptions {
  readonly title: string
  /** Where the boot script is served (`BrowserAccess` serves it at `<base>/access/mini-app.js`). */
  readonly bootScript: string
  /** Where the sign-in is posted (`<base>/access/telegram`). */
  readonly signInPath: string
  /** Where a session already held is checked (`<base>/access/session`), so a reload does not sign in again. */
  readonly sessionPath: string
  /** The app's entry module, imported once the session exists. */
  readonly appScript: string
  /** The app's stylesheets, linked in the head. */
  readonly stylesheets?: readonly string[]
  /** The app's markup inside `<body>`, before the status line. Default: none. */
  readonly bodyHtml?: string
  /** Which of the page's CSS custom properties take which Telegram theme colour, e.g. `{ '--background': 'bg_color' }`. */
  readonly theme?: Readonly<Record<string, TelegramThemeParam>>
}

export interface MiniAppPolicyOptions {
  /** The app sets inline styles (`style-src 'unsafe-inline'`). Default: false. */
  readonly inlineStyles?: boolean
}

const escapeHtml = (text: string): string =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')

/** JSON a `<script type="application/json">` can hold: no `<` to end the element early. */
const inertJson = (value: unknown): string => JSON.stringify(value).replaceAll('<', '\\u003c')

/**
 * The shell's Content-Security-Policy: everything from the page's own origin, plus exactly
 * Telegram's script. It applies to the Mini App route only; every other page keeps its own policy.
 * No page may frame it, so Telegram Web's iframe cannot host it; the native clients open it in a
 * web view of their own.
 */
export function miniAppContentSecurityPolicy(options: MiniAppPolicyOptions = {}): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${TELEGRAM_SCRIPT_SOURCE}`,
    `style-src 'self'${options.inlineStyles === true ? " 'unsafe-inline'" : ''}`,
    "connect-src 'self'",
    "img-src 'self' data:",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ')
}

/** The headers the shell is served with. */
export function miniAppHeaders(options: MiniAppPolicyOptions = {}): Record<string, string> {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': miniAppContentSecurityPolicy(options),
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  }
}

/** The shell's HTML. Telegram's script comes first in the head, as Telegram asks. */
export function renderMiniAppShell(options: MiniAppShellOptions): string {
  const config = {
    signIn: options.signInPath,
    session: options.sessionPath,
    app: options.appScript,
    theme: options.theme ?? {},
  }
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    `<script src="${TELEGRAM_WEB_APP_SCRIPT}"></script>`,
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>${escapeHtml(options.title)}</title>`,
    ...(options.stylesheets ?? []).map(
      (href) => `<link rel="stylesheet" href="${escapeHtml(href)}">`,
    ),
    `<script type="application/json" id="loopzero-mini-app">${inertJson(config)}</script>`,
    `<script type="module" src="${escapeHtml(options.bootScript)}"></script>`,
    '</head>',
    '<body>',
    options.bodyHtml ?? '',
    '<p id="loopzero-mini-app-status" role="status"></p>',
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/**
 * The boot script, served from the page's own origin. It reads the shell's JSON, tells Telegram the
 * page is ready and expanded, copies the theme colours onto the page's custom properties and the
 * stable viewport height onto `--loopzero-viewport-height`, posts `initData` (and the fragment's
 * `launchTicket`, when a launch button put one there) to the sign-in unless a
 * session is already held, and imports the app once the session cookie is set. Outside Telegram it says so and loads nothing.
 */
export const MINI_APP_BOOT_JS = `const config = JSON.parse(document.getElementById('loopzero-mini-app').textContent)
const status = document.getElementById('loopzero-mini-app-status')
const webApp = window.Telegram && window.Telegram.WebApp
const say = (text) => { status.textContent = text }
const root = document.documentElement
// Resolved against the page, not this script, so a relative entry means the same as in the page.
const appUrl = new URL(config.app, document.baseURI).href

function applyTheme() {
  const params = webApp.themeParams || {}
  for (const [property, name] of Object.entries(config.theme)) {
    const value = params[name]
    if (typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value)) root.style.setProperty(property, value)
  }
  root.classList.toggle('dark', webApp.colorScheme === 'dark')
  root.style.colorScheme = webApp.colorScheme === 'dark' ? 'dark' : 'light'
}

function applyViewport() {
  const height = webApp.viewportStableHeight
  if (typeof height === 'number' && height > 0) root.style.setProperty('--loopzero-viewport-height', height + 'px')
}

async function start() {
  if (!webApp || typeof webApp.initData !== 'string' || webApp.initData === '') {
    say('Open this page from the Telegram bot.')
    return
  }
  webApp.ready()
  webApp.expand()
  applyTheme()
  applyViewport()
  webApp.onEvent('themeChanged', applyTheme)
  webApp.onEvent('viewportChanged', (event) => { if (event && event.isStateStable) applyViewport() })
  const held = await fetch(config.session)
  if (held.ok) {
    await import(appUrl)
    return
  }
  // A launch button puts a one-use ticket in the fragment; the menu button opens the page without one.
  const launchTicket = new URLSearchParams(location.hash.slice(1)).get('launchTicket')
  const response = await fetch(config.signIn, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(launchTicket ? { initData: webApp.initData, launchTicket } : { initData: webApp.initData }),
  })
  if (!response.ok) {
    let reason = ''
    try { reason = (await response.json()).message || '' } catch { reason = '' }
    say(reason || 'Telegram sign-in was refused (' + response.status + ').')
    return
  }
  say('')
  await import(appUrl)
}

start().catch(() => say('The panel could not start. Close it and open it again from the bot.'))
`
