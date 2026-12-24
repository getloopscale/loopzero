import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, expect, it, vi } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'turns-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
vi.stubEnv('BOTS_DATA_DIR', root)

/** The model, held until the test lets each turn end. */
const started: string[] = []
const ends: (() => void)[] = []
vi.mock('loopzero/server/agent', async (original) => ({
  ...(await original<typeof import('loopzero/server/agent')>()),
  runAgentTurn: ({ message }: { message: string }) =>
    new Promise((end) => {
      started.push(message)
      ends.push(() => end({ status: 'done', text: `Re: ${message}` }))
    }),
}))
const { isWorking, runBot } = await import('./agent.js')
const { readTeam } = await import('./team.js')

it('answers two messages that arrive together one after the other', async () => {
  const [bot] = (await readTeam()).bots
  if (bot === undefined) throw new Error('The team starts with no bot.')
  const both = Promise.all([runBot(bot, undefined, 'one'), runBot(bot, undefined, 'two')])

  await vi.waitFor(() => expect(started).toEqual(['one']))
  expect(isWorking(bot.handle)).toBe(true)
  ends[0]?.()
  await vi.waitFor(() => expect(started).toEqual(['one', 'two']))
  ends[1]?.()

  expect(await both).toEqual([
    { status: 'done', text: 'Re: one' },
    { status: 'done', text: 'Re: two' },
  ])
  expect(isWorking(bot.handle)).toBe(false)
})
