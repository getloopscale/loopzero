import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { writeDaemonManifest } from '../../packages/loopzero/src/server/daemon/daemon-manifest.js'
import {
  DuplicateDaemonNameError,
  listDaemonFiles,
  scanDaemons,
} from '../../packages/loopzero/src/server/daemon/daemon-scan.js'
import { makeFixtureProject } from '../lib/fixture-project.js'

let root: string

beforeEach(() => {
  root = makeFixtureProject('loopzero-daemon-scan-')
  mkdirSync(join(root, 'server', 'daemons'), { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const daemons = (): string => join(root, 'server', 'daemons')

const daemonModule = (name: string): string => `
import { defineDaemon } from '${join(process.cwd(), 'packages/loopzero/src/server/daemon/define-daemon.ts')}'
export default defineDaemon('${name}', { start: () => {} })
`

describe('scanDaemons', () => {
  it('returns nothing for a missing directory', async () => {
    expect(await scanDaemons(join(root, 'server', 'nope'))).toEqual([])
  })

  it('returns each daemon sorted by name, skipping private helpers and dotfiles', async () => {
    writeFileSync(join(daemons(), 'b.ts'), daemonModule('zulu'))
    writeFileSync(join(daemons(), 'a.ts'), daemonModule('alpha'))
    writeFileSync(join(daemons(), '_shared.ts'), 'export const x = 1\n')
    writeFileSync(join(daemons(), '.DS_Store'), '')

    const nodes = await scanDaemons(daemons())

    expect(nodes).toEqual([
      { name: 'alpha', filePath: join(daemons(), 'a.ts') },
      { name: 'zulu', filePath: join(daemons(), 'b.ts') },
    ])
    expect(new Set(listDaemonFiles(daemons()))).toEqual(
      new Set([join(daemons(), 'a.ts'), join(daemons(), 'b.ts')]),
    )
  })

  it('throws DuplicateDaemonNameError when two files use one name', async () => {
    writeFileSync(join(daemons(), 'a.ts'), daemonModule('bot'))
    writeFileSync(join(daemons(), 'b.ts'), daemonModule('bot'))

    await expect(scanDaemons(daemons())).rejects.toBeInstanceOf(DuplicateDaemonNameError)
  })

  it('throws on a file without a defineDaemon default export', async () => {
    writeFileSync(join(daemons(), 'bad.ts'), 'export const nope = 1\n')

    await expect(scanDaemons(daemons())).rejects.toThrow(/bad\.ts.*default export/)
  })
})

describe('writeDaemonManifest', () => {
  it('writes the scanned daemons with paths relative to the project', async () => {
    writeFileSync(join(daemons(), 'bot.ts'), daemonModule('discord-bot'))
    const path = join(root, 'daemons.json')

    writeDaemonManifest(path, await scanDaemons(daemons()), root)

    const manifest: unknown = JSON.parse(readFileSync(path, 'utf-8'))
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      daemons: [{ name: 'discord-bot', filePath: 'server/daemons/bot.ts' }],
    })
  })
})
