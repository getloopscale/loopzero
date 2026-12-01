import { watch as fsWatch, type FSWatcher } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

import { readSnapshot, reloadInstanceConfig, type ReloadEvent } from './reload.js'

import type { InstanceKey } from './index.js'

export interface WatchOptions {
  /** Default 250. */
  readonly debounceMs?: number
  /** Throw to refuse: `candidate` is the running environment with the hot changes, `successor` also holds the changed start-only keys. */
  readonly validate?: (
    candidate: Readonly<NodeJS.ProcessEnv>,
    successor: Readonly<NodeJS.ProcessEnv>,
  ) => void
  readonly onEvent: (event: ReloadEvent) => void
}

/**
 * Watches the directory of the file and of every file it includes (so a rename-over is seen),
 * debounced. After each reload the set of watched files follows the includes the file now has.
 */
export function watchInstanceConfig(
  keys: Readonly<Record<string, InstanceKey>>,
  path: string,
  env: NodeJS.ProcessEnv,
  options: WatchOptions,
): { close(): void } {
  let accepted: Readonly<Record<string, string>> = {}
  let files: string[] = []
  try {
    accepted = readSnapshot(path, files)
  } catch {
    // an unreadable file starts from nothing; the next change is checked, and `files` holds what was reached
  }
  if (files.length === 0) files = [resolve(path)]
  const mainDirectory = dirname(resolve(path))
  let closed = false
  let timer: NodeJS.Timeout | undefined
  const watchers = new Map<string, { watcher: FSWatcher; names: Set<string> }>()
  const close = (): void => {
    closed = true
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    for (const { watcher } of watchers.values()) watcher.close()
    watchers.clear()
  }
  const emit = (event: ReloadEvent): void => {
    if (!closed) options.onEvent(event)
  }
  const fail = (cause: unknown): void => {
    const was = closed
    close()
    if (!was) options.onEvent({ kind: 'watch-failed', cause })
  }
  const schedule = (): void => {
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(run, options.debounceMs ?? 250)
    timer.unref()
  }
  const follow = (reached: readonly string[]): void => {
    // an event handler may have closed the watcher during the reload
    if (closed) return
    const wanted = new Map<string, Set<string>>([[mainDirectory, new Set()]])
    for (const file of reached) {
      const dir = dirname(file)
      const names = wanted.get(dir) ?? new Set<string>()
      names.add(basename(file))
      wanted.set(dir, names)
    }
    for (const [dir, entry] of watchers) {
      if (!wanted.has(dir)) {
        entry.watcher.close()
        watchers.delete(dir)
      }
    }
    for (const [dir, names] of wanted) {
      const existing = watchers.get(dir)
      if (existing !== undefined) {
        existing.names = names
        continue
      }
      let watcher: FSWatcher
      try {
        watcher = fsWatch(dir, (_type, file) => {
          if (closed || (file !== null && !(watchers.get(dir)?.names.has(file) ?? false))) return
          schedule()
        })
      } catch (cause) {
        // An included file in a directory that does not exist was already reported by the reload
        // that refused it; its directory is watched once a later reload reaches the file.
        if (dir !== mainDirectory && (cause as NodeJS.ErrnoException).code === 'ENOENT') continue
        fail(cause)
        return
      }
      watcher.unref()
      watcher.on('error', fail)
      watchers.set(dir, { watcher, names })
    }
  }
  function run(): void {
    timer = undefined
    if (closed) return
    const reached: string[] = []
    const { result, accepted: next } = reloadInstanceConfig(
      keys,
      path,
      env,
      accepted,
      options.validate,
      reached,
    )
    accepted = next
    if (result.kind !== 'unchanged') emit(result)
    follow(reached.length === 0 ? [resolve(path)] : reached)
  }
  follow(files)
  return { close }
}
