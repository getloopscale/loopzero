import { writeAtomic } from '../_internal/atomic-write.js'

import type { DaemonNode } from './daemon-scan.js'

export const DAEMON_MANIFEST_SCHEMA_VERSION = 1 as const

export interface DaemonManifestEntry {
  readonly name: string
  readonly filePath: string
}

export interface DaemonManifest {
  readonly schemaVersion: typeof DAEMON_MANIFEST_SCHEMA_VERSION
  readonly generatedAt: string
  readonly daemons: readonly DaemonManifestEntry[]
}

/** Build a `DaemonManifest` from scanned nodes, with file paths relative to `projectRoot`. */
export function buildDaemonManifest(
  nodes: readonly DaemonNode[],
  projectRoot?: string,
): DaemonManifest {
  return {
    schemaVersion: DAEMON_MANIFEST_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    daemons: nodes.map((n) => ({
      name: n.name,
      filePath: projectRoot ? relativize(n.filePath, projectRoot) : n.filePath,
    })),
  }
}

/** Write the daemon manifest to `path` atomically, from scanned nodes or a built manifest. */
export function writeDaemonManifest(
  path: string,
  input: readonly DaemonNode[] | DaemonManifest,
  projectRoot?: string,
): void {
  const manifest = isDaemonManifest(input) ? input : buildDaemonManifest(input, projectRoot)
  writeAtomic(path, JSON.stringify(manifest, null, 2))
}

/** Whether `value` has the shape `writeDaemonManifest` writes. `loopzero start` checks what it reads. */
export function isDaemonManifest(value: unknown): value is DaemonManifest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'schemaVersion' in value &&
    value.schemaVersion === DAEMON_MANIFEST_SCHEMA_VERSION &&
    'daemons' in value &&
    Array.isArray(value.daemons) &&
    value.daemons.every(
      (entry: unknown) =>
        typeof entry === 'object' &&
        entry !== null &&
        'filePath' in entry &&
        typeof entry.filePath === 'string',
    )
  )
}

function relativize(absPath: string, root: string): string {
  if (absPath.startsWith(root)) {
    const trimmed = absPath.slice(root.length)
    return trimmed.startsWith('/') ? trimmed.slice(1) : trimmed
  }
  return absPath
}
