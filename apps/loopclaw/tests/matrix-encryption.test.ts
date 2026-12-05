import { join } from 'node:path'

import { MatrixAdapter } from 'loopzero-gateway-matrix'
import { describe, expect, it } from 'vitest'

import { adapterBuilders } from '../src/channels/adapter-factory.js'
import { resolvePlatforms } from '../src/channels/platforms.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'

const MATRIX = {
  LOOPCLAW_MATRIX_HOMESERVER_URL: 'http://127.0.0.1:8008',
  LOOPCLAW_MATRIX_ACCESS_TOKEN: 'syt_matrix_secret_token',
  LOOPCLAW_MATRIX_USER_ID: '@bot:localhost',
}

describe('LOOPCLAW_MATRIX_ENCRYPTION', () => {
  it('keeps the crypto store under the state directory and masks the store password', () => {
    const resolved = resolvePlatforms({
      ...MATRIX,
      LOOPCLAW_MATRIX_ENCRYPTION: 'on',
      LOOPCLAW_MATRIX_ENCRYPTION_PASSWORD: 'store-password-value',
      LOOPCLAW_STATE_DIR: '/var/lib/loopclaw',
    })
    const [matrix] = resolved.configured
    expect(matrix?.platform).toBe('matrix')
    expect(matrix?.settings).toMatchObject({
      homeserverUrl: 'http://127.0.0.1:8008',
      accessToken: 'syt_matrix_secret_token',
      userId: '@bot:localhost',
      encryptionStoreDir: join('/var/lib/loopclaw', 'matrix-crypto'),
      encryptionPassword: 'store-password-value',
    })
    expect(resolved.secrets).toEqual(expect.arrayContaining(['syt_matrix_secret_token', 'store-password-value']))
  })

  it('gives a labelled account a store of its own', () => {
    const resolved = resolvePlatforms({
      ...MATRIX,
      LOOPCLAW_MATRIX_HOMESERVER_URL__WORK: 'http://127.0.0.1:8009',
      LOOPCLAW_MATRIX_ACCESS_TOKEN__WORK: 'syt_work_token',
      LOOPCLAW_MATRIX_USER_ID__WORK: '@work:localhost',
      LOOPCLAW_MATRIX_ENCRYPTION: 'on',
      LOOPCLAW_MATRIX_ENCRYPTION__WORK: 'on',
      LOOPCLAW_STATE_DIR: '/var/lib/loopclaw',
    })
    const dirs = resolved.configured.map((entry) => entry.settings.encryptionStoreDir)
    expect(dirs).toEqual([join('/var/lib/loopclaw', 'matrix-crypto'), join('/var/lib/loopclaw', 'matrix-crypto-work')])
  })

  it('skips Matrix, naming LOOPCLAW_STATE_DIR, when encryption has nowhere to keep its store', () => {
    const resolved = resolvePlatforms({ ...MATRIX, LOOPCLAW_MATRIX_ENCRYPTION: 'on' })
    expect(resolved.configured).toEqual([])
    expect(resolved.skipped.find((entry) => entry.platform === 'matrix')?.missing).toEqual(['LOOPCLAW_STATE_DIR'])
  })

  it('refuses any value but on or off, naming the variable', () => {
    let error: unknown
    try {
      resolvePlatforms({ ...MATRIX, LOOPCLAW_MATRIX_ENCRYPTION: 'yes' })
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(LoopClawConfigError)
    expect((error as Error).message).toBe('LOOPCLAW_MATRIX_ENCRYPTION must be on or off, not "yes"')
  })

  it('reads Matrix through the descriptor as before when encryption is off', () => {
    const resolved = resolvePlatforms({ ...MATRIX, LOOPCLAW_MATRIX_ENCRYPTION: 'off' })
    expect(resolved.configured[0]?.settings).toEqual({
      homeserverUrl: 'http://127.0.0.1:8008',
      accessToken: 'syt_matrix_secret_token',
      userId: '@bot:localhost',
    })
  })

  it('builds the Matrix adapter with encryption from those settings, without connecting', () => {
    const { configured } = resolvePlatforms({ ...MATRIX, LOOPCLAW_MATRIX_ENCRYPTION: 'on', LOOPCLAW_STATE_DIR: '/var/lib/loopclaw' })
    const [builder] = adapterBuilders(configured)
    const adapter = builder?.build()
    expect(adapter).toBeInstanceOf(MatrixAdapter)
    expect((adapter as unknown as { opts: { encryption?: unknown } }).opts.encryption).toEqual({
      storeDir: join('/var/lib/loopclaw', 'matrix-crypto'),
    })
  })
})
