import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import launcher from './sea-launcher.cjs'

const { ENTRY_LOADER_NAME, StandaloneRuntimeError, classifyInvocation, runRuntimeScript } = launcher

const scratch = []
/** A directory holding a fake executable path and its `runtime/` directory with one service entry. */
function standaloneDir() {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-sea-launcher-'))
  scratch.push(dir)
  const serviceDir = join(dir, 'runtime', 'dist', 'service')
  mkdirSync(serviceDir, { recursive: true })
  writeFileSync(join(serviceDir, 'package.json'), '{"type":"module"}')
  writeFileSync(join(dir, 'runtime', ENTRY_LOADER_NAME), "'use strict'\nmodule.exports = (url) => import(url)\n")
  return { dir, execPath: join(dir, 'loopclaw'), serviceDir }
}
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('sea-launcher', () => {
  it('treats a command name as the command line', () => {
    const { execPath } = standaloneDir()
    expect(classifyInvocation(execPath, [execPath, execPath, 'start'])).toEqual({ kind: 'cli' })
  })

  it('treats no argument as the command line', () => {
    const { execPath } = standaloneDir()
    expect(classifyInvocation(execPath, [execPath, execPath])).toEqual({ kind: 'cli' })
  })

  it('treats an absolute path outside runtime/ as the command line, never as a script', () => {
    const { dir, execPath } = standaloneDir()
    writeFileSync(join(dir, 'elsewhere.js'), '')
    expect(classifyInvocation(execPath, [execPath, execPath, join(dir, 'elsewhere.js')])).toEqual({ kind: 'cli' })
  })

  it('runs an absolute path inside runtime/ as a script', () => {
    const { execPath, serviceDir } = standaloneDir()
    writeFileSync(join(serviceDir, 'main.js'), '')
    expect(classifyInvocation(execPath, [execPath, execPath, join(serviceDir, 'main.js')])).toMatchObject({
      kind: 'script',
      path: join(serviceDir, 'main.js'),
    })
  })

  it('names the incomplete runtime when the entry inside runtime/ is missing', () => {
    const { execPath, serviceDir } = standaloneDir()
    const call = () => classifyInvocation(execPath, [execPath, execPath, join(serviceDir, 'main.js')])
    expect(call).toThrow(StandaloneRuntimeError)
    expect(call).toThrow(/complete runtime\/ directory/)
  })

  it('refuses a runtime/ path that is a symbolic link to a file outside it', () => {
    const { dir, execPath, serviceDir } = standaloneDir()
    writeFileSync(join(dir, 'outside.js'), '')
    symlinkSync(join(dir, 'outside.js'), join(serviceDir, 'linked.js'))
    expect(() => classifyInvocation(execPath, [execPath, execPath, join(serviceDir, 'linked.js')])).toThrow(/outside/)
  })

  it('runs the entry with argv as node would give it: [execPath, entry, ...args]', async () => {
    const { execPath, serviceDir } = standaloneDir()
    const entry = join(serviceDir, 'main.js')
    writeFileSync(entry, 'await Promise.resolve()\nglobalThis.__launcherArgv = [...globalThis.__launcherProcess.argv]\n')
    const fakeProcess = { execPath, argv: [execPath, execPath, entry, '--profile', 'work'] }
    globalThis.__launcherProcess = fakeProcess

    await runRuntimeScript(classifyInvocation(execPath, fakeProcess.argv), fakeProcess)

    expect(globalThis.__launcherArgv).toEqual([execPath, entry, '--profile', 'work'])
  })

  it('reports an entry that fails to load as a StandaloneRuntimeError naming it', async () => {
    const { execPath, serviceDir } = standaloneDir()
    const entry = join(serviceDir, 'broken.js')
    writeFileSync(entry, "import 'a-package-that-is-not-there'\n")
    const fakeProcess = { execPath, argv: [execPath, execPath, entry] }

    await expect(runRuntimeScript(classifyInvocation(execPath, fakeProcess.argv), fakeProcess)).rejects.toThrow(
      new RegExp(`cannot load ${entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    )
  })

  it('names the missing loader when runtime/ was not built by build:sea', async () => {
    const { dir, execPath, serviceDir } = standaloneDir()
    rmSync(join(dir, 'runtime', ENTRY_LOADER_NAME))
    writeFileSync(join(serviceDir, 'main.js'), '')
    const fakeProcess = { execPath, argv: [execPath, execPath, join(serviceDir, 'main.js')] }

    await expect(runRuntimeScript(classifyInvocation(execPath, fakeProcess.argv), fakeProcess)).rejects.toThrow(/pnpm build:sea/)
  })
})
