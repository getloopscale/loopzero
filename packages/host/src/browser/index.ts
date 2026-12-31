import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { McpServerConfig } from 'loopzero-sdk'

import { HostError } from '../host-error.js'

export type {
  BrowserInput,
  BrowserKeyInput,
  BrowserMouseInput,
  BrowserTextInput,
  InputModifiers,
} from './browser-input.js'
export { listBrowserTabs } from './cdp-session.js'
export type { BrowserTab } from './cdp-session.js'
export { readBrowserPage } from './page-snapshot.js'
export type { BrowserPage } from './page-snapshot.js'
export { mayChangeSomething, startBrowserGate } from './request-gate.js'
export type {
  BlockedLiveConnection,
  BrowserGate,
  BrowserGateOptions,
  BrowserRequest,
  HeldBrowserRequest,
  SentRequest,
} from './request-gate.js'
export { startBrowserScreencast } from './screencast.js'
export type {
  BrowserScreencast,
  BrowserScreencastOptions,
  ScreencastFrame,
  ScreencastMetadata,
} from './screencast.js'
export { createSharedBrowser, launchChromium } from './shared-browser.js'
export type {
  BrowserConnection,
  BrowserLauncher,
  LaunchedBrowser,
  SharedBrowser,
} from './shared-browser.js'

/**
 * The variable `browserMcpServer` hands the CDP headers to the proxy in: an environment value, never
 * an argument, so a token in them is not on any command line. The proxy removes it from the server's
 * environment and writes the headers into the server's private config file.
 */
export const BROWSER_CDP_HEADERS_ENV = 'LOOPZERO_BROWSER_CDP_HEADERS'

/** The tool that runs model-written JavaScript in the server process; it is denied whatever `deny` says. */
export const UNSAFE_BROWSER_TOOL = 'browser_run_code_unsafe'

interface BrowserMcpServerBase {
  /** More tool names to leave out; `browser_run_code_unsafe` is always left out. */
  readonly deny?: readonly string[]
  /**
   * An absolute directory the server writes its files into (screenshots, snapshots, downloads).
   * The caller owns it and its contents stay after the server exits. Default: a fresh temporary
   * directory, removed when the server exits.
   */
  readonly outputDir?: string
}

export interface IsolatedBrowserOptions extends BrowserMcpServerBase {
  /** Headless Chromium on a fresh profile per session. */
  readonly mode: 'isolated'
  /**
   * Absolute path of a Playwright storage state file (cookies and local storage, as
   * `context.storageState({ path })` writes it). Each session starts with it, so the agent begins
   * signed in. A relative path throws a `HostError` (`browser_storage_state`).
   */
  readonly storageState?: string
}

export interface SharedBrowserOptions extends BrowserMcpServerBase {
  /** Attach to a browser several sessions share; each session works in a tab of its own. */
  readonly mode: 'shared'
  /** The CDP endpoint `createSharedBrowser().start()` resolves to. */
  readonly cdpEndpoint: string
  /** Headers to send with the CDP connection, such as an authenticated relay's `Authorization` (`connect().headers`). */
  readonly cdpHeaders?: Readonly<Record<string, string>>
  /**
   * `own` (default): a new tab for each session. `last`: go on in the tab that was opened last and close
   * the others, for a browser with one session at a time, whose agent comes back to where it was.
   */
  readonly tab?: 'own' | 'last'
}

export type BrowserMcpServerOptions = IsolatedBrowserOptions | SharedBrowserOptions

/** What the tests inject. */
export interface BrowserMcpServerDeps {
  readonly resolveCli?: () => string
  /** The proxy script to run; default the one shipped next to this module. */
  readonly proxyPath?: string
}

const ISOLATED_PLAYWRIGHT_CONFIG = JSON.stringify({
  browser: {
    browserName: 'chromium',
    launchOptions: { channel: 'chromium-headless-shell', chromiumSandbox: false },
  },
})

/**
 * The absolute path of the `playwright-mcp` CLI of the `@playwright/mcp` this package depends on,
 * read from that package's own `package.json` (it exports no `cli.js` subpath). The CLI
 * {@link browserMcpServer} runs when no `resolveCli` is given. Throws a `HostError`
 * (`browser_no_cli`) when the manifest declares no such bin.
 *
 * @public
 */
export function resolvePlaywrightMcpCli(): string {
  const manifestPath = createRequire(import.meta.url).resolve('@playwright/mcp/package.json')
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the manifest require.resolve found for our own dependency
  const { bin } = JSON.parse(readFileSync(manifestPath, 'utf8')) as { readonly bin?: unknown }
  const entry =
    typeof bin === 'string'
      ? bin
      : (bin as Readonly<Record<string, unknown>> | undefined)?.['playwright-mcp']
  if (typeof entry !== 'string')
    throw new HostError('browser_no_cli', `${manifestPath} declares no playwright-mcp bin`)
  return join(dirname(manifestPath), entry)
}

/** Throws the `HostError` a malformed option deserves, before anything is resolved or spawned. */
function assertBrowserOptions(options: BrowserMcpServerOptions): void {
  if (options.outputDir !== undefined && !isAbsolute(options.outputDir)) {
    throw new HostError(
      'browser_output_dir',
      `outputDir must be an absolute path, got "${options.outputDir}"`,
    )
  }
  if (
    options.mode === 'isolated' &&
    options.storageState !== undefined &&
    !isAbsolute(options.storageState)
  ) {
    throw new HostError(
      'browser_storage_state',
      `storageState must be an absolute path, got "${options.storageState}"`,
    )
  }
  if (options.mode === 'shared' && options.cdpEndpoint === '') {
    throw new HostError(
      'browser_cdp_endpoint',
      'shared mode needs the cdpEndpoint of a started shared browser',
    )
  }
}

/** The Playwright MCP flags of an isolated session, with its storage state when one is given. */
function isolatedArgs(options: IsolatedBrowserOptions): string[] {
  const args = ['--headless', '--isolated']
  if (options.storageState !== undefined) args.push('--storage-state', options.storageState)
  return args
}

/**
 * The stdio MCP server config for a browser the agent drives (Playwright MCP). The server runs behind
 * a proxy that leaves `browser_run_code_unsafe` and the `deny` tools out of the tool list, refuses
 * calls to them, confines the server's files to `outputDir`, and inlines page snapshots. Calls run
 * one at a time.
 *
 * The proxy and Playwright's output-directory setting are not an operating-system sandbox: tools such
 * as `browser_evaluate` still run page-side JavaScript, and the browser reaches the network.
 */
export function browserMcpServer(
  options: BrowserMcpServerOptions,
  deps: BrowserMcpServerDeps = {},
): McpServerConfig {
  assertBrowserOptions(options)
  const cliPath = (deps.resolveCli ?? resolvePlaywrightMcpCli)()
  const proxyPath = deps.proxyPath ?? fileURLToPath(new URL('./proxy-entry.js', import.meta.url))
  const proxyArgs: string[] = []
  if (options.outputDir !== undefined) proxyArgs.push('--output-dir', options.outputDir)
  for (const name of options.deny ?? []) proxyArgs.push('--deny', name)
  const serverArgs =
    options.mode === 'shared' ? ['--cdp-endpoint', options.cdpEndpoint] : isolatedArgs(options)
  if (options.mode === 'isolated') proxyArgs.push('--playwright-config', ISOLATED_PLAYWRIGHT_CONFIG)
  if (options.mode === 'shared' && options.tab === 'last')
    proxyArgs.push('--last-tab-of', options.cdpEndpoint)
  const cdpHeaders = options.mode === 'shared' ? options.cdpHeaders : undefined
  return {
    type: 'stdio',
    command: process.execPath,
    args: [proxyPath, ...proxyArgs, '--', cliPath, ...serverArgs],
    // Merged after the SDK's scrub, so it reaches the proxy, which takes it out before the server starts.
    ...(cdpHeaders === undefined
      ? {}
      : { env: { [BROWSER_CDP_HEADERS_ENV]: JSON.stringify(cdpHeaders) } }),
    // One step's calls run in the order listed: a wait or snapshot must not run while a navigate loads.
    sequential: true,
  }
}
