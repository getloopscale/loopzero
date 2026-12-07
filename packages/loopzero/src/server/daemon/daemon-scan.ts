/* eslint-disable security/detect-non-literal-fs-filename --
 * Build-time scanner: caller-controlled directory paths only.
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

import { importUserModule } from '../../config/import-user-module.js'
import { compareByCodeUnit } from '../_internal/compare-by-code-unit.js'
import { walkSourceFiles } from '../_internal/scan-walker.js'

import { isDaemonDefinition } from './define-daemon.js'

export interface DaemonNode {
  readonly name: string
  readonly filePath: string
}

export class DuplicateDaemonNameError extends Error {
  readonly code = 'DUPLICATE_DAEMON_NAME'
  constructor(
    public readonly daemonName: string,
    public readonly filePaths: readonly string[],
  ) {
    super(
      `Duplicate daemon name "${daemonName}" defined in: ${filePaths.join(', ')}. ` +
        'Daemon names must be unique across server/daemons/.',
    )
    this.name = 'DuplicateDaemonNameError'
  }
}

const DAEMON_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs'])

/**
 * The daemon files under `daemonsDir`, without importing them: private helpers (`_x.ts`) and
 * dotfiles are skipped. Shared by the build scan and by `loopzero dev`, which loads the same files
 * through Vite.
 */
export function listDaemonFiles(daemonsDir: string): string[] {
  if (!existsSync(daemonsDir)) return []
  const filePaths: string[] = []
  walkSourceFiles(daemonsDir, { extensions: DAEMON_EXTENSIONS }, (p) => {
    const base = basename(p)
    if (base.startsWith('_') || base.startsWith('.')) return
    filePaths.push(p)
  })
  return filePaths
}

/**
 * Import every daemon file under `daemonsDir` and return what each declares, sorted by name. Throws
 * on a file without a `defineDaemon` default export and with `DuplicateDaemonNameError` when two
 * files use one name.
 */
export async function scanDaemons(daemonsDir: string): Promise<DaemonNode[]> {
  const nodes: DaemonNode[] = []
  for (const filePath of listDaemonFiles(daemonsDir)) {
    let mod: { default?: unknown }
    try {
      mod = await importUserModule(filePath)
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`Failed to import daemon file "${filePath}": ${reason}`)
    }
    const exported = mod.default
    if (!isDaemonDefinition(exported)) {
      throw new Error(
        `Daemon file "${filePath}" is missing a valid default export. ` +
          'Expected `export default defineDaemon(name, { start })`.',
      )
    }
    nodes.push({ name: exported.name, filePath })
  }

  const byName = new Map<string, string[]>()
  for (const node of nodes) {
    const bucket = byName.get(node.name) ?? []
    bucket.push(node.filePath)
    byName.set(node.name, bucket)
  }
  for (const [name, paths] of byName) {
    if (paths.length > 1) {
      throw new DuplicateDaemonNameError(name, paths)
    }
  }

  return nodes.sort((a, b) => compareByCodeUnit(a.name, b.name))
}
