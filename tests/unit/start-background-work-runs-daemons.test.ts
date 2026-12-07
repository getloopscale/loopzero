import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startBackgroundWork } from '../../packages/loopzero/src/cli/commands/start/background-work.js'

/**
 * `loopzero start` runs the daemons `loopzero build` listed in `daemons.json` beside the server, says
 * so in the boot log and stops them on shutdown.
 */
afterEach(() => {
  vi.restoreAllMocks()
})

function distWithDaemons(names: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopzero-background-'))
  writeFileSync(
    join(dir, 'daemons.json'),
    JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-12-07T00:00:00.000Z',
      daemons: names.map((name) => ({ name, filePath: `server/daemons/${name}.ts` })),
    }),
  )
  return dir
}

describe('startBackgroundWork with daemons', () => {
  it('starts each declared daemon, reports it and stops it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const events: string[] = []
    const signals: AbortSignal[] = []
    const dir = distWithDaemons(['bot', 'feed'])
    const loadModule = (path: string): unknown => {
      const name = path.endsWith('bot.ts') ? 'bot' : 'feed'
      return Promise.resolve({
        default: {
          name,
          start: ({ signal }: { signal: AbortSignal }) => {
            signals.push(signal)
            events.push(`start ${name}`)
            return () => {
              events.push(`stop ${name}`)
            }
          },
        },
      })
    }

    const background = await startBackgroundWork({}, dir, dir, loadModule)
    await new Promise((resolve) => setImmediate(resolve))

    expect(background.summaries).toEqual(['Daemons: 2 running in-process'])
    expect(events).toEqual(['start bot', 'start feed'])

    await background.stop()

    expect(new Set(events.slice(2))).toEqual(new Set(['stop bot', 'stop feed']))
    expect(signals.every((s) => s.aborted)).toBe(true)
  })

  it('reports nothing when the build declared no daemons', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loopzero-background-'))

    const background = await startBackgroundWork({}, dir, dir, () => {
      throw new Error('must not load any module')
    })

    expect(background.summaries).toEqual([])
    await background.stop()
  })
})
