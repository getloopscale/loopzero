import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { TalkError } from '../../src/talk/talk-error.js'
import {
  buildWakeEngine,
  fetchWakeModel,
  loadWakeAssets,
  type CommandRunner,
  verifyPinnedFiles,
  WAKE_ENGINE,
  WAKE_MODEL,
} from '../../src/talk/wake-assets.js'

const sha256 = (bytes: Uint8Array | string): string =>
  createHash('sha256').update(bytes).digest('hex')

const dirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'talk-wake-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** The error `run` throws; fails the test when it throws none. */
function caught(run: () => unknown): Error {
  try {
    run()
  } catch (error) {
    return error as Error
  }
  throw new Error('expected a throw')
}

describe('verifyPinnedFiles', () => {
  it('returns the bytes of every file whose hash matches its pin', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'a.bin'), 'alpha')
    const files = verifyPinnedFiles(dir, [
      { name: 'a.bin', sha256: sha256('alpha'), contentType: 'application/octet-stream' },
    ])
    expect(new TextDecoder().decode(files.get('a.bin'))).toBe('alpha')
  })

  it('refuses a file whose hash differs from its pin, naming both hashes', () => {
    const dir = tempDir()
    writeFileSync(join(dir, 'a.bin'), 'tampered')
    const pin = sha256('alpha')
    const error = caught(() =>
      verifyPinnedFiles(dir, [
        { name: 'a.bin', sha256: pin, contentType: 'application/octet-stream' },
      ]),
    )
    expect(error).toMatchObject({ code: 'wake_file_mismatch' })
    expect(error.message).toContain(pin)
    expect(error.message).toContain(sha256('tampered'))
  })
})

describe('loadWakeAssets', () => {
  it('fails with the build command when the engine is missing', () => {
    const error = caught(() =>
      loadWakeAssets({
        engineDir: join(tempDir(), 'none'),
        modelDir: tempDir(),
        wakeWords: ['hey loopzero'],
      }),
    )
    expect(error).toBeInstanceOf(TalkError)
    expect(error).toMatchObject({ code: 'wake_engine_missing' })
    expect(error.message).toContain('loopzero-talk-wake build-engine')
  })

  it('hashes the engine files rather than only checking that they exist', () => {
    const engineDir = tempDir()
    // Files with the right names and the wrong bytes.
    for (const file of WAKE_ENGINE.files) writeFileSync(join(engineDir, file.name), 'x')
    expect(
      caught(() => loadWakeAssets({ engineDir, modelDir: tempDir(), wakeWords: ['hey'] })),
    ).toMatchObject({ code: 'wake_file_mismatch' })
  })

  it('names a missing file with the hint it is given', () => {
    const error = caught(() =>
      verifyPinnedFiles(join(tempDir(), 'none'), WAKE_MODEL.files, {
        code: 'wake_model_missing',
        hint: 'run `loopzero-talk-wake fetch-model`',
      }),
    )
    expect(error).toMatchObject({ code: 'wake_model_missing' })
    expect(error.message).toContain('loopzero-talk-wake fetch-model')
  })
})

describe('fetchWakeModel', () => {
  it('refuses an archive whose hash is not the pinned one and leaves the directory empty', async () => {
    const dir = join(tempDir(), 'model')
    const failure = fetchWakeModel({
      dir,
      fetch: async () => new Response(new Uint8Array([1, 2, 3])),
    })
    await expect(failure).rejects.toMatchObject({ code: 'wake_file_mismatch' })
    await expect(failure).rejects.toThrow(WAKE_MODEL.archiveSha256)
    expect(() => readdirSync(dir)).toThrow()
  })

  it('reports an HTTP failure with its status and the URL', async () => {
    const failure = fetchWakeModel({
      dir: join(tempDir(), 'model'),
      fetch: async () => new Response('gone', { status: 404 }),
    })
    await expect(failure).rejects.toMatchObject({ code: 'wake_fetch_failed' })
    await expect(failure).rejects.toThrow('HTTP 404')
    await expect(failure).rejects.toThrow(WAKE_MODEL.archiveUrl)
  })
})

describe('buildWakeEngine', () => {
  it('runs a no-cache docker build into a fresh directory and refuses output off its pins', async () => {
    const calls: string[][] = []
    const run: CommandRunner = async (command, args) => {
      calls.push([command, ...args])
      const dest = args.find((arg) => arg.startsWith('type=local,dest='))!.slice(16)
      mkdirSync(dest, { recursive: true })
      for (const file of WAKE_ENGINE.files) writeFileSync(join(dest, file.name), 'not the build')
      return { exitCode: 0, output: '' }
    }
    const outDir = join(tempDir(), 'engine')
    await expect(buildWakeEngine({ outDir, run })).rejects.toMatchObject({
      code: 'wake_file_mismatch',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.slice(0, 3)).toEqual(['docker', 'build', '--no-cache'])
    expect(() => readdirSync(outDir)).toThrow()
  })

  it('reports a failed docker build with the end of its output', async () => {
    const run: CommandRunner = async () => ({ exitCode: 1, output: 'emcc: error: out of memory' })
    const failure = buildWakeEngine({ outDir: join(tempDir(), 'engine'), run })
    await expect(failure).rejects.toMatchObject({ code: 'wake_build_failed' })
    await expect(failure).rejects.toThrow('emcc: error: out of memory')
  })
})
