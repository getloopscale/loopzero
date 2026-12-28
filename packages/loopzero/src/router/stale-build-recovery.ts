/**
 * Keeps a tab that was open during a deploy working.
 *
 * A build names its chunks by content, so after a deploy the page chunks an open tab still points
 * at are gone, and the next navigation fails to import its page. The document the server sends now
 * tells the two causes apart: a different entry script means a new build, and a reload lands on the
 * page the user asked for; the same entry script means the import failed for another reason, and
 * the route's error boundary is right to show it.
 */

/** How long a server that does not answer, as during a restart, is asked again. */
const SERVER_WAIT_MS = 15_000
const RETRY_EVERY_MS = 1_000
const RELOADED_FOR_KEY = 'loopzero:reloaded-for-build'

/** What the loader needs from the browser. */
export interface PageHost {
  /** The module scripts this document was loaded with. */
  loadedScripts(): string[]
  /** The module scripts of the document the server sends now; `undefined` while it cannot answer. */
  servedScripts(timeoutMs: number): Promise<string[] | undefined>
  reload(): void
  /** The build this tab last reloaded for. */
  lastReload(): string | null
  /** Records the build before a reload. `false` when the browser cannot keep it. */
  rememberReload(build: string): boolean
  now(): number
  wait(ms: number): Promise<void>
}

type PageLoader = <T>(load: () => Promise<T>) => Promise<T>

export function createPageLoader(host: PageHost): PageLoader {
  let checking: Promise<boolean> | undefined

  async function servedScripts(): Promise<string[] | undefined> {
    const deadline = host.now() + SERVER_WAIT_MS
    while (host.now() < deadline) {
      const scripts = await host.servedScripts(deadline - host.now())
      if (scripts !== undefined) return scripts
      await host.wait(RETRY_EVERY_MS)
    }
    return undefined
  }

  /** Whether the page is being reloaded onto a new build. */
  async function reloadOntoNewBuild(): Promise<boolean> {
    const served = await servedScripts()
    if (served === undefined) return false
    const loaded = new Set(host.loadedScripts())
    if (served.every((script) => loaded.has(script))) return false
    const build = served.join(' ')
    // Without the record, a cache that keeps serving the old document would reload forever.
    if (host.lastReload() === build || !host.rememberReload(build)) return false
    host.reload()
    return true
  }

  return async (load) => {
    try {
      return await load()
    } catch (error) {
      checking ??= reloadOntoNewBuild().then((reloading) => {
        if (!reloading) checking = undefined
        return reloading
      })
      // Never settles: the page is on its way out, and an error screen would flash before it goes.
      if (await checking) return new Promise<never>(() => undefined)
      try {
        return await load()
      } catch {
        throw error
      }
    }
  }
}

function moduleScripts(root: Document): string[] {
  return [...root.querySelectorAll('script[type="module"][src]')].map(
    (script) => script.getAttribute('src') ?? '',
  )
}

const browser: PageHost = {
  loadedScripts: () => moduleScripts(document),
  servedScripts: async (timeoutMs) => {
    let response: Response
    let html: string
    try {
      response = await fetch(window.location.href, {
        cache: 'no-store',
        headers: { accept: 'text/html' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      html = await response.text()
    } catch {
      return undefined // offline, or the server is restarting
    }
    if (response.status >= 500) return undefined
    return moduleScripts(new DOMParser().parseFromString(html, 'text/html'))
  },
  reload: () => {
    window.location.reload()
  },
  lastReload: () => {
    try {
      return window.sessionStorage.getItem(RELOADED_FOR_KEY)
    } catch {
      return null
    }
  },
  rememberReload: (build) => {
    try {
      window.sessionStorage.setItem(RELOADED_FOR_KEY, build)
      return true
    } catch {
      return false // storage is blocked or full
    }
  },
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/** Imports a route's page. The generated route manifest wraps every page import with it. */
export const loadPage: PageLoader = createPageLoader(browser)
