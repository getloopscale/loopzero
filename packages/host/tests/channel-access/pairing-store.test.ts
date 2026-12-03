import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFilePairingStore } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import { openAccountPairingStore, PairingStoreError } from '../../src/channel-access/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pairing-store-'))
  dirs.push(dir)
  return dir
}
const fileOf = (dir: string): unknown => JSON.parse(readFileSync(join(dir, 'pairing.json'), 'utf8'))

describe('openAccountPairingStore', () => {
  it('pairs a sender on the account their code was issued for, wherever the owner approves it', async () => {
    const dir = tempDir()
    const store = openAccountPairingStore({ dir })

    const code = store.forAccount('alerts').issue('telegram', '42')
    const approved = await store.forAccount('default').approve(code)

    expect(approved).toEqual({ ok: true, platform: 'telegram', senderId: '42' })
    expect(store.isPaired('telegram', '42', 'alerts')).toBe(true)
    expect(store.isPaired('telegram', '42', 'default')).toBe(false)
    expect(store.forAccount('default').isPaired('telegram', '42')).toBe(false)
    expect(fileOf(dir)).toEqual({ paired: [], accounts: { alerts: ['telegram:42'] } })
    expect(statSync(join(dir, 'pairing.json')).mode & 0o777).toBe(0o600)
  })

  it('reads a file the gateway store wrote as pairings of every account, and the gateway store still reads its file', async () => {
    const dir = tempDir()
    const gateway = createFilePairingStore({ dir })
    await gateway.approve(gateway.issue('telegram', '7'))
    const store = openAccountPairingStore({ dir })

    await store.pair('telegram', '8', 'alerts')

    expect(store.isPaired('telegram', '7', 'alerts')).toBe(true)
    expect(store.isPaired('telegram', '7', 'default')).toBe(true)
    expect(store.paired('telegram', 'alerts')).toEqual({
      every: ['telegram:7'],
      own: ['telegram:8'],
    })
    expect(createFilePairingStore({ dir }).isPaired('telegram', '7')).toBe(true)
  })

  it('removes a pairing of one account, and on the default account the one of every account too, as OpenClaw does', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'pairing.json'), JSON.stringify({ paired: ['telegram:7'] }))
    const store = openAccountPairingStore({ dir })
    await store.pair('telegram', '7', 'alerts')
    await store.pair('telegram', '7', 'default')

    const onAlerts = await store.unpair('telegram', '7', 'alerts')
    const again = await store.unpair('telegram', '7', 'alerts')
    const onDefault = await store.unpair('telegram', '7', 'default')

    expect(onAlerts).toEqual({ removed: true, removedEvery: false })
    expect(again).toEqual({ removed: false, removedEvery: false })
    expect(onDefault).toEqual({ removed: true, removedEvery: true })
    expect(store.isPaired('telegram', '7', 'alerts')).toBe(false)
    expect(fileOf(dir)).toEqual({ paired: [] })
  })

  it('pairs directly, reports a pairing already there, and moves its revision on every saved change', async () => {
    const store = openAccountPairingStore({ dir: tempDir() })
    const start = store.revision

    expect(await store.pair('email', 'Ana@Example.org', 'default')).toBe(true)
    expect(await store.pair('email', 'ana@example.org', 'default')).toBe(false)
    expect(store.isPaired('email', 'ANA@example.org', 'default')).toBe(true)
    expect(store.revision).toBe(start + 1)
  })

  it('refuses a file that is not a pairing file, and an account that is no account id', async () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'pairing.json'), '{"paired": "telegram:7"}')
    expect(() => openAccountPairingStore({ dir })).toThrow(PairingStoreError)
    const store = openAccountPairingStore({ dir: tempDir() })
    await expect(store.pair('telegram', '7', 'Not An Id')).rejects.toThrow(PairingStoreError)
  })

  it('forgets a code after an hour, and gives the same code while one is pending', async () => {
    let now = 0
    const store = openAccountPairingStore({ dir: tempDir(), clock: () => now })
    const code = store.issue('telegram', '42', 'default')
    expect(store.issue('telegram', '42', 'default')).toBe(code)
    now = 3_600_001

    expect(await store.approve(code)).toEqual({ ok: false, reason: 'unknown_or_expired' })
  })
})
