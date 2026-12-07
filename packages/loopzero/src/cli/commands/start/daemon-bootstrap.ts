import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { isDaemonManifest } from '../../../server/daemon/daemon-manifest.js'
import type { DaemonDefinition } from '../../../server/daemon/daemon-types.js'
import { isDaemonDefinition } from '../../../server/daemon/define-daemon.js'

/**
 * Reads the daemon manifest `loopzero build` writes and re-loads each definition, the daemons twin
 * of `loadJobDefinitions`. The manifest names WHICH files hold a daemon; the definition comes from
 * the module, so a stale build cannot run a `start` the source no longer has.
 */
export async function loadDaemonDefinitions(
  manifestPath: string,
  projectRoot: string,
  loadModule: (filePath: string) => unknown,
): Promise<DaemonDefinition[]> {
  if (!existsSync(manifestPath)) return []
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf-8'))
  if (!isDaemonManifest(manifest)) {
    throw new Error(
      `"${manifestPath}" is not a daemon manifest this version of loopzero can read. ` +
        'Re-run `loopzero build`.',
    )
  }
  return loadDaemonModules(
    manifest.daemons.map((entry) => resolve(projectRoot, entry.filePath)),
    loadModule,
  )
}

/**
 * Import each file and take its `defineDaemon` default export, refusing a file without one. Shared
 * with `loopzero dev`, which lists the files itself and loads them through Vite.
 */
export async function loadDaemonModules(
  filePaths: readonly string[],
  loadModule: (filePath: string) => unknown,
): Promise<DaemonDefinition[]> {
  const definitions: DaemonDefinition[] = []
  for (const filePath of filePaths) {
    const mod: unknown = await loadModule(filePath)
    const exported =
      typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : undefined
    if (!isDaemonDefinition(exported)) {
      throw new Error(
        `"${filePath}" is listed as a daemon but has no valid default export. ` +
          "Expected `export default defineDaemon(name, { start })` from 'loopzero/server/daemon'. " +
          'Re-run `loopzero build` if the file changed since the last build.',
      )
    }
    definitions.push(exported)
  }
  return definitions
}
