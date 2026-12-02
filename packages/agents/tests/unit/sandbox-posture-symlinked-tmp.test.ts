import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { assertHostToolsPosture, SandboxPostureError } from '../../src/sandbox-backends-entry.js'

/**
 * Where `/tmp` points on this simulated host, as `/tmp -> /private/tmp` on macOS. Only `/tmp` is
 * redirected; every other path resolves as the real filesystem says.
 */
const redirect = vi.hoisted(() => ({ tmpTarget: '' }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const realpathSync = ((path: string) =>
    path === '/tmp' && redirect.tmpTarget !== ''
      ? redirect.tmpTarget
      : actual.realpathSync(path)) as typeof actual.realpathSync
  return { ...actual, realpathSync, default: { ...actual, realpathSync } }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  redirect.tmpTarget = ''
  for (const cleanup of cleanups.splice(0)) cleanup()
})

describe('assertHostToolsPosture on a host whose /tmp is a symlink', () => {
  it('refuses a workspace under the directory /tmp points at', () => {
    const base = join(homedir(), '.cache', 'loopzero-agents-tests')
    mkdirSync(base, { recursive: true, mode: 0o700 })
    const privateTmp = realpathSync(mkdtempSync(join(base, 'private-tmp-')))
    cleanups.push(() => rmSync(privateTmp, { recursive: true, force: true }))
    redirect.tmpTarget = privateTmp
    const workspace = join(privateTmp, 'ws')
    const toolRoot = join(workspace, 'files')
    mkdirSync(toolRoot, { recursive: true })

    let refusal: unknown
    try {
      assertHostToolsPosture({
        hostTools: true,
        chosenMode: 'workspace-write',
        enforced: true,
        toolRoot,
        workspace,
        protectedPaths: [],
        names: { mode: 'APP_SANDBOX', hostTools: 'APP_HOST_TOOLS' },
      })
    } catch (error) {
      refusal = error
    }

    expect(refusal).toBeInstanceOf(SandboxPostureError)
    expect((refusal as SandboxPostureError).message).toBe(
      `APP_HOST_TOOLS=on refuses the workspace ${workspace}: it lies under /tmp, which the sandboxed shell can write`,
    )
  })
})
