import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { SessionInstanceResult, SessionInstanceSpec } from './session-instance.js'

const INSTANCE = join(import.meta.dirname, 'session-instance.ts')
const TSX_LOADER = import.meta.resolve('tsx')

export interface InstanceDirectories {
  readonly root: string
  readonly workspace: string
  readonly stateDir: string
  readonly home: string
}

/** Fresh workspace, state and home directories under `base`; `remove` deletes them all. */
export function instanceDirectories(base: string, label: string): InstanceDirectories & { remove(): void } {
  mkdirSync(base, { recursive: true })
  const root = mkdtempSync(join(base, `loopclaw-live-${label}-`))
  const paths = { root, workspace: join(root, 'workspace'), stateDir: join(root, 'state'), home: join(root, 'home') }
  for (const path of [paths.workspace, paths.stateDir, paths.home]) mkdirSync(path)
  return { ...paths, remove: () => rmSync(root, { recursive: true, force: true }) }
}

/**
 * Runs `session-instance.ts` to the end of the spec's steps in a process of its own, with the
 * model and key of this process; what the platform saw comes back with the instance's log.
 */
export function runSessionInstance(spec: SessionInstanceSpec, home: string): Promise<SessionInstanceResult & { readonly log: string }> {
  const stamp = `${String(process.pid)}-${String(Date.now())}`
  const specFile = join(spec.workspace, '..', `spec-${stamp}.json`)
  const resultFile = join(spec.workspace, '..', `result-${stamp}.json`)
  writeFileSync(specFile, JSON.stringify(spec))
  const child = spawn(process.execPath, ['--import', TSX_LOADER, INSTANCE, specFile, resultFile], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
      LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let err = ''
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
  return new Promise((resolve, reject) =>
    child.once('exit', (code) =>
      code === 0
        ? resolve({ ...(JSON.parse(readFileSync(resultFile, 'utf8')) as SessionInstanceResult), log: err })
        : reject(new Error(`the instance exited ${String(code)}: ${err.slice(-4000)}`)),
    ),
  )
}
