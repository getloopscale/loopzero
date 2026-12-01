import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { describe, expect, it } from 'vitest'

import { UsageError } from '../src/cli-args.js'
import { type WorkerProfile, workerCommand } from '../src/worker/worker.js'

function pairedIo(profile: Partial<WorkerProfile>, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'worker-serve-'))
  const stored: WorkerProfile = { url: 'ws://127.0.0.1:1/control', token: 't'.repeat(64), name: 'gpu-box', inference: 'worker', ...profile }
  writeFileSync(join(dir, 'worker.json'), JSON.stringify(stored))
  const stderr = new PassThrough()
  let errors = ''
  stderr.on('data', (chunk: Buffer) => (errors += chunk.toString()))
  return {
    io: { env: { LOOPCLAW_STATE_DIR: dir, ...env }, stdout: new PassThrough(), stderr, signal: AbortSignal.abort() },
    errors: () => errors,
  }
}

describe('loopclaw worker serve', () => {
  it('refuses a device paired with gateway inference, whose turns are not its own to run', async () => {
    const { io } = pairedIo({ inference: 'gateway' }, { LOOPCLAW_MODEL: 'local/m' })
    await expect(workerCommand(['serve'], io)).rejects.toThrow(UsageError)
  })

  it('refuses to serve without LOOPCLAW_MODEL, the model the worker runs', async () => {
    const { io } = pairedIo({})
    await expect(workerCommand(['serve'], io)).rejects.toThrow(/LOOPCLAW_MODEL/)
  })

  it('ends with 0 and never connects when it is stopped before it starts', async () => {
    const { io, errors } = pairedIo({}, { LOOPCLAW_MODEL: 'local/m' })
    expect(await workerCommand(['serve'], io)).toBe(0)
    expect(errors()).toBe('')
  })
})
