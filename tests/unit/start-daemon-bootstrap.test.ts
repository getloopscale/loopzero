import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { loadDaemonDefinitions } from '../../packages/loopzero/src/cli/commands/start/daemon-bootstrap.js'

function manifestDir(daemons: unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopzero-daemon-'))
  writeFileSync(
    join(dir, 'daemons.json'),
    JSON.stringify({ schemaVersion: 1, generatedAt: '2026-12-07T00:00:00.000Z', daemons }),
  )
  return dir
}

describe('loadDaemonDefinitions', () => {
  it('returns no definitions when the build wrote no manifest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loopzero-daemon-'))

    const defs = await loadDaemonDefinitions(join(dir, 'daemons.json'), dir, () => {
      throw new Error('must not load any module')
    })

    expect(defs).toEqual([])
  })

  it('loads the definition of every daemon the manifest declares', async () => {
    const dir = manifestDir([{ name: 'bot', filePath: 'server/daemons/bot.ts' }])
    const start = (): void => {}

    const defs = await loadDaemonDefinitions(join(dir, 'daemons.json'), dir, (path) => {
      expect(path).toBe(join(dir, 'server/daemons/bot.ts'))
      return Promise.resolve({ default: { name: 'bot', start } })
    })

    expect(defs).toEqual([{ name: 'bot', start }])
  })

  it('refuses a declared file without a valid default export', async () => {
    const dir = manifestDir([{ name: 'bot', filePath: 'server/daemons/bot.ts' }])

    await expect(
      loadDaemonDefinitions(join(dir, 'daemons.json'), dir, () =>
        Promise.resolve({ default: { name: 'bot' } }),
      ),
    ).rejects.toThrow(/bot\.ts.*no valid default export/)
  })

  it('refuses a manifest it cannot read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loopzero-daemon-'))
    writeFileSync(join(dir, 'daemons.json'), JSON.stringify({ schemaVersion: 99, daemons: [] }))

    await expect(
      loadDaemonDefinitions(join(dir, 'daemons.json'), dir, () => Promise.resolve({})),
    ).rejects.toThrow(/Re-run `loopzero build`/)
  })
})
