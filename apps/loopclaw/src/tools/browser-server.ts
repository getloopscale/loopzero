import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { browserMcpServer, resolvePlaywrightMcpCli, type BrowserLauncher } from 'loopzero-host/browser'
import type { McpServerConfig } from 'loopzero-sdk'

import { LoopClawConfigError } from '../control-plane/errors.js'

/** What the browser server is started from, resolved once at start. */
export interface BrowserSettings {
  /** The `playwright-mcp` CLI of the pinned `@playwright/mcp`. */
  readonly cliPath: string
  /** The loopback CDP endpoint of the instance's shared browser; absent, each session starts an isolated one. */
  readonly cdpEndpoint?: string
  /** Headers the CDP endpoint needs: the observer container's relay token. */
  readonly cdpHeaders?: Readonly<Record<string, string>>
  /** True with `LOOPCLAW_BROWSER_OBSERVER`: the browser is the observer container's Chromium. */
  readonly observed?: boolean
}

/** What the tests inject; the process passes nothing. */
export interface BrowserDeps {
  readonly resolveCli?: () => string
  /** Where Playwright keeps its browsers. Default: `PLAYWRIGHT_BROWSERS_PATH`, else `~/.cache/ms-playwright`. */
  readonly browsersDir?: string
  /** Starts the shared Chromium; the tests inject one so no browser is needed. */
  readonly launch?: BrowserLauncher
}

type Env = Readonly<Record<string, string | undefined>>

const INSTALL_HINT = 'run `pnpm --filter loopclaw run browser:install`'
/** The directory names Playwright gives a Chromium build: the full browser or the headless shell. */
const CHROMIUM_BUILD = /^chromium(_headless_shell)?-\d+$/

/** The codes a module that is not installed (or not exposed) raises on resolution. */
const NOT_RESOLVED = new Set(['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'])

function resolveCliOrRefuse(resolveCli: () => string): string {
  try {
    return resolveCli()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? ''
    // `loopzero-host/browser` reports an `@playwright/mcp` whose manifest declares no CLI with this code.
    if (code === 'browser_no_cli') throw new LoopClawConfigError((error as Error).message, { variable: 'LOOPCLAW_BROWSER' })
    if (!NOT_RESOLVED.has(code)) throw error
    throw new LoopClawConfigError(`LOOPCLAW_BROWSER=on needs @playwright/mcp, which does not resolve; run \`pnpm install\``, {
      variable: 'LOOPCLAW_BROWSER',
    })
  }
}

function browsersDirOf(env: Env, deps: BrowserDeps): string {
  if (deps.browsersDir !== undefined) return deps.browsersDir
  const fromEnv = env.PLAYWRIGHT_BROWSERS_PATH?.trim()
  // `0` is Playwright's "inside the package" layout, not a directory named 0; it is not looked up.
  if (fromEnv === '0') {
    throw new LoopClawConfigError(
      `LOOPCLAW_BROWSER=on does not support PLAYWRIGHT_BROWSERS_PATH=0 (browsers inside the package); unset it or name a directory`,
      { variable: 'PLAYWRIGHT_BROWSERS_PATH' },
    )
  }
  return fromEnv === undefined || fromEnv === '' ? join(homedir(), '.cache', 'ms-playwright') : fromEnv
}

/** A Chromium build directory in `dir`, followed through symlinks: a dangling one does not count. */
function hasChromium(dir: string): boolean {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (error) {
    // Absent, or a file: no browser can be launched from it. Anything else (EACCES) is not a
    // missing install, and is raised as it is.
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return false
    throw error
  }
  return names.some((name) => CHROMIUM_BUILD.test(name) && statSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory() === true)
}

/**
 * `LOOPCLAW_BROWSER`: unset or empty is off; `on` resolves the server CLI and checks a Chromium
 * build is installed, refusing the start when either is missing (plan D2); anything else is refused.
 */
export function readBrowser(env: Env, deps: BrowserDeps = {}): BrowserSettings | undefined {
  const value = env.LOOPCLAW_BROWSER
  const observer = env.LOOPCLAW_BROWSER_OBSERVER?.trim()
  if (observer === 'on' || observer === 'control') {
    // The observer's container holds the Chromium the agent drives, so no local build is needed.
    if (value !== undefined && value !== '' && value !== 'on')
      throw new LoopClawConfigError(`LOOPCLAW_BROWSER must be "on" or unset, not "${value}"`, { variable: 'LOOPCLAW_BROWSER' })
    return { cliPath: resolveCliOrRefuse(deps.resolveCli ?? resolvePlaywrightMcpCli), observed: true }
  }
  if (value === undefined || value === '') return undefined
  if (value !== 'on') {
    throw new LoopClawConfigError(`LOOPCLAW_BROWSER must be "on" or unset, not "${value}"`, { variable: 'LOOPCLAW_BROWSER' })
  }
  const cliPath = resolveCliOrRefuse(deps.resolveCli ?? resolvePlaywrightMcpCli)
  const dir = browsersDirOf(env, deps)
  if (!hasChromium(dir)) {
    throw new LoopClawConfigError(`LOOPCLAW_BROWSER=on found no Chromium build in ${dir}; ${INSTALL_HINT}`, {
      variable: 'LOOPCLAW_BROWSER',
    })
  }
  return { cliPath }
}

/** The start line that says whether the browser is on. */
export function browserLine(settings: BrowserSettings | undefined): string {
  if (settings === undefined) return 'tools: browser is off (LOOPCLAW_BROWSER unset)'
  if (settings.observed === true)
    return 'tools: browser is on (chromium in the observer container, shared by sessions, started on first use; watch it with loopclaw observer)'
  return settings.cdpEndpoint === undefined
    ? 'tools: browser is on (headless chromium, isolated profile)'
    : 'tools: browser is on (headless chromium, persistent profile shared by sessions, started on first use)'
}

/**
 * The stdio server a `/control` agent spawns, built by `browserMcpServer` of `loopzero-host/browser`:
 * headless Chromium on a fresh profile per session, or the shared browser when an endpoint is known.
 * The host's proxy leaves `browser_run_code_unsafe` out of the tool list and owns the server's file
 * root. It carries neither `env` nor `envPolicy`, so the SDK's `inherit-scrubbed` default applies (NFR-004).
 */
export function browserServer(settings: BrowserSettings): McpServerConfig {
  const deps = { resolveCli: () => settings.cliPath }
  return browserMcpServer(
    settings.cdpEndpoint === undefined
      ? { mode: 'isolated' }
      : { mode: 'shared', cdpEndpoint: settings.cdpEndpoint, ...(settings.cdpHeaders === undefined ? {} : { cdpHeaders: settings.cdpHeaders }) },
    deps,
  )
}
