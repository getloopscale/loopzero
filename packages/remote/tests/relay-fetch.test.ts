import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { parseRemoteCli, RemoteCliUsageError } from '../src/cli-commands.js'
import {
  fetchRelayBinary,
  relayAssetFor,
  RemoteRelayFetchError,
  relayRunArgs,
} from '../src/relay/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lz-relay-'))
  dirs.push(dir)
  return dir
}

/** An archive shaped like the release's: one `./iroh-relay` entry. No network. */
function fixtureArchive(): { bytes: Uint8Array; sha256: string } {
  const source = tempDir()
  writeFileSync(join(source, 'iroh-relay'), '#!/bin/sh\necho relay\n')
  const archive = join(tempDir(), 'relay.tar.gz')
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the fixture archive is made by the same system tar the fetch unpacks with
  const made = spawnSync('tar', ['-czf', archive, '-C', source, './iroh-relay'])
  expect(made.status).toBe(0)
  const bytes = new Uint8Array(readFileSync(archive))
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') }
}

describe('fetchRelayBinary', () => {
  it('unpacks only a binary whose archive has the pinned digest, executable', async () => {
    const { bytes, sha256 } = fixtureArchive()
    const dir = tempDir()
    let asked = ''
    const binary = await fetchRelayBinary({
      dir,
      asset: { name: 'relay.tar.gz', sha256 },
      download: async (url) => {
        asked = url
        return bytes
      },
    })
    expect(asked).toBe('https://github.com/n0-computer/iroh/releases/download/v1.5.0/relay.tar.gz')
    expect(readFileSync(binary, 'utf8')).toContain('echo relay')
    expect(statSync(binary).mode & 0o111).not.toBe(0)
  })

  it('refuses an archive whose digest differs and unpacks nothing', async () => {
    const { bytes } = fixtureArchive()
    const dir = tempDir()
    await expect(
      fetchRelayBinary({
        dir,
        asset: { name: 'relay.tar.gz', sha256: '0'.repeat(64) },
        download: async () => bytes,
      }),
    ).rejects.toMatchObject({
      reason: 'digest_mismatch',
    })
    expect(existsSync(join(dir, 'iroh-relay'))).toBe(false)
  })

  it('reports a failed download as a typed error', async () => {
    await expect(
      fetchRelayBinary({
        dir: tempDir(),
        asset: { name: 'x', sha256: '0'.repeat(64) },
        download: async () => Promise.reject(new Error('offline')),
      }),
    ).rejects.toBeInstanceOf(RemoteRelayFetchError)
  })

  it('reports an archive without the binary as a typed unpack error', async () => {
    const source = tempDir()
    mkdirSync(join(source, 'other'))
    const archive = join(tempDir(), 'empty.tar.gz')
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- as in fixtureArchive
    const made = spawnSync('tar', ['-czf', archive, '-C', source, './other'])
    expect(made.status).toBe(0)
    const bytes = new Uint8Array(readFileSync(archive))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    await expect(
      fetchRelayBinary({
        dir: tempDir(),
        asset: { name: 'empty.tar.gz', sha256 },
        download: async () => bytes,
      }),
    ).rejects.toMatchObject({
      reason: 'unpack',
    })
  })
})

describe('relayAssetFor', () => {
  it('pins a release archive and digest for linux and macOS', () => {
    expect(relayAssetFor('linux', 'x64')).toEqual({
      name: 'iroh-relay-v1.5.0-x86_64-unknown-linux-musl.tar.gz',
      sha256: '935892e4ad570d694f7ad2780f800077b99fd72d9a56ac982792fdd04ef631b4',
    })
    expect(relayAssetFor('darwin', 'arm64').name).toBe(
      'iroh-relay-v1.5.0-aarch64-apple-darwin.tar.gz',
    )
  })

  it('refuses a platform with no prebuilt relay, naming how to build one', () => {
    expect(() => relayAssetFor('win32', 'x64')).toThrow(/cargo install iroh-relay@1\.5\.0/)
  })
})

describe('the loopzero-remote command line', () => {
  it('parses fetch and run with their options', () => {
    expect(parseRemoteCli(['relay', 'fetch'], '/home/u')).toEqual({
      kind: 'relay-fetch',
      dir: '/home/u/.loopzero/relay',
    })
    expect(parseRemoteCli(['relay', 'run', '--dev', '--dir', '/opt/r'], '/home/u')).toEqual({
      kind: 'relay-run',
      dir: '/opt/r',
      mode: { dev: true },
    })
    expect(
      parseRemoteCli(['relay', 'run', '--config', '/etc/relay.toml'], '/home/u'),
    ).toMatchObject({ mode: { configPath: '/etc/relay.toml' } })
    expect(relayRunArgs({ configPath: '/etc/relay.toml' })).toEqual([
      '--config-path',
      '/etc/relay.toml',
    ])
  })

  it('refuses an unknown command, an unknown option, a missing value and an ambiguous run', () => {
    expect(() => parseRemoteCli(['tunnel'])).toThrow(RemoteCliUsageError)
    expect(() => parseRemoteCli(['relay', 'fetch', '--dev'])).toThrow(/unknown option --dev/)
    expect(() => parseRemoteCli(['relay', 'fetch', '--dir'])).toThrow(/needs a value/)
    expect(() => parseRemoteCli(['relay', 'run'])).toThrow(/exactly one/)
    expect(() => parseRemoteCli(['relay', 'run', '--dev', '--config', 'x'])).toThrow(/exactly one/)
  })
})
