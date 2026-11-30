import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ServiceCommandError, createSystemdBackend, followFile } from '../../src/service/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function logFile(initial?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'follow-log-'))
  dirs.push(dir)
  const path = join(dir, 'app.log')
  if (initial !== undefined) writeFileSync(path, initial)
  return path
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('followFile', () => {
  it('gives only what is written after it starts, and ends when aborted', async () => {
    const path = logFile('old line\n')
    const seen: string[] = []
    const stop = new AbortController()
    const done = followFile(path, (text) => seen.push(text), { signal: stop.signal, pollMs: 10 })
    appendFileSync(path, 'first\n')
    await until(() => seen.join('') === 'first\n', 'the first line')
    appendFileSync(path, 'second\n')
    await until(() => seen.join('') === 'first\nsecond\n', 'the second line')
    stop.abort()
    await expect(done).resolves.toBeUndefined()
  })

  it('starts over when the file is replaced by a shorter one', async () => {
    const path = logFile('a long line that a rotation removes\n')
    const seen: string[] = []
    const stop = new AbortController()
    const done = followFile(path, (text) => seen.push(text), { signal: stop.signal, pollMs: 10 })
    writeFileSync(path, 'new\n')
    await until(() => seen.join('') === 'new\n', 'the line of the new file')
    stop.abort()
    await expect(done).resolves.toBeUndefined()
  })

  it('waits for a file that does not exist yet', async () => {
    const path = logFile()
    const seen: string[] = []
    const stop = new AbortController()
    const done = followFile(path, (text) => seen.push(text), { signal: stop.signal, pollMs: 10 })
    writeFileSync(path, 'born\n')
    await until(() => seen.join('') === 'born\n', 'the first line of the new file')
    stop.abort()
    await expect(done).resolves.toBeUndefined()
  })
})

describe('the systemd backend following a log', () => {
  it('follows the user journal of the unit from now on, until it is stopped', async () => {
    const calls: { command: string; args: readonly string[] }[] = []
    const seen: string[] = []
    const stop = new AbortController()
    const backend = createSystemdBackend({
      follower: (command, args, onText) => {
        calls.push({ command, args })
        onText('line\n')
        stop.abort()
        return Promise.resolve(143)
      },
    })
    await backend.follow('loopclaw', (text) => seen.push(text), { signal: stop.signal })
    expect(calls).toEqual([
      {
        command: 'journalctl',
        args: ['--user', '-u', 'loopclaw.service', '-f', '-n', '0', '--no-pager', '-o', 'cat'],
      },
    ])
    expect(seen).toEqual(['line\n'])
  })

  it('fails with the exit code when journalctl ends by itself', async () => {
    const backend = createSystemdBackend({ follower: () => Promise.resolve(1) })
    await expect(
      backend.follow('loopclaw', () => undefined, { signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(ServiceCommandError)
  })

  it('refuses a label that is not a plain name', async () => {
    const backend = createSystemdBackend({ follower: () => Promise.resolve(0) })
    await expect(
      backend.follow('../x', () => undefined, { signal: new AbortController().signal }),
    ).rejects.toThrow()
  })
})
