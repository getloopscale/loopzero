/** The WebChat page: an HTML shell that loads the bundle `build:web` writes, and where that bundle is. */

import { readdirSync } from 'node:fs'

import { renderHostedChatShell } from 'loopzero/server/http'

import { WEBCHAT_ROUTE } from './paths.js'

const SCRIPT = 'text/javascript; charset=utf-8'

/** The two files the page's shell loads. */
const ENTRY_ASSETS = {
  'app.js': SCRIPT,
  'app.css': 'text/css; charset=utf-8',
} as const

/** A lazy chunk as `build:web` names it: `chunk-<hash>.js`, with no path separator in it. */
const CHUNK_NAME = /^chunk-[A-Z0-9]+\.js$/

/**
 * The assets served by name and nothing else: the two entry files and the lazy chunks found in
 * `assetsDir` when the routes are built. The list is fixed then, so no URL path reaches the file
 * system; a chunk written later is not served until the next start.
 */
export function webchatAssets(assetsDir: string | URL): Readonly<Record<string, string>> {
  let names: string[] = []
  try {
    names = readdirSync(assetsDir)
  } catch (error) {
    // No directory means the bundle is not built; `GET /webchat` already answers 503 for that.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const chunks = names.filter((name) => CHUNK_NAME.test(name)).sort()
  return { ...ENTRY_ASSETS, ...Object.fromEntries(chunks.map((name) => [name, SCRIPT])) }
}

/**
 * Where `build:web` writes the bundle: `apps/loopclaw/dist/web/assets/`, the same directory from
 * `src/webchat/` under tsx and from `dist/webchat/` once compiled (EC-5).
 */
export const WEBCHAT_ASSETS_DIR = new URL('../../dist/web/assets/', import.meta.url)

/** The page's shell. `main.tsx` mounts the app on `#root` (EC-10). */
export function renderPage(): string {
  return renderHostedChatShell(WEBCHAT_ROUTE, 'LoopClaw')
}
