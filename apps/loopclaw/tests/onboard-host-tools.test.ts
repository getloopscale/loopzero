import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it } from 'vitest'

import { parseOnboard } from '../src/cli-args.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { type OnboardIo, onboard } from '../src/onboard.js'
import { readChatToolPolicy } from '../src/tools/tool-policy.js'
import { configFile, FLAGS, cleanScratch, harness, readBack } from './support/onboard-harness.js'
import { existsSync } from 'node:fs'

/**
 * Onboarding offers the owners' shell (getloopscale/loopzero#52). On 2026-12-10, with loopclaw 0.5.2
 * from npm, an onboarded instance gave the owner no tool in the WebChat: onboard never set
 * LOOPCLAW_HOST_TOOLS, and the agent answered that it had no terminal.
 */

afterEach(cleanScratch)

const confined = () => ({ ok: true as const, bin: '/usr/bin/bwrap' })
const unconfined = () => ({ ok: false as const, reason: 'bwrap not found on PATH' })

const ownerProfile = (env: NodeJS.ProcessEnv) =>
  readChatToolPolicy(env, () => true, new Map()).profileFor('telegram', '1', 'main')

describe("onboard and the owners' shell", () => {
  it('turns it on with --yes --host-tools, giving the owner the coding profile', async () => {
    const h = harness()

    const written = readBack(await onboard({ ...FLAGS, hostTools: true }, { ...h.io, detectSandbox: confined }))

    expect(written.LOOPCLAW_HOST_TOOLS).toBe('on')
    expect(ownerProfile(written)).toBe('coding')
  })

  it('leaves it off with --yes and no --host-tools', async () => {
    const h = harness()

    const written = readBack(await onboard(FLAGS, { ...h.io, detectSandbox: confined }))

    expect(ownerProfile(written)).toBeUndefined()
  })

  it('refuses --host-tools where bubblewrap is missing, and writes nothing', async () => {
    const h = harness()

    const refused = onboard({ ...FLAGS, hostTools: true }, { ...h.io, detectSandbox: unconfined })

    await expect(refused).rejects.toThrow(LoopClawConfigError)
    await expect(refused).rejects.toThrow(/bubblewrap/)
    expect(existsSync(configFile(h))).toBe(false)
  })

  it('reads --host-tools from the command line', () => {
    expect(parseOnboard(['--yes', '--host-tools']).hostTools).toBe(true)
    expect(parseOnboard(['--yes']).hostTools).toBe(false)
  })

  it.each([
    ['on where bubblewrap confines the shell', confined, 'on'],
    ['off where bubblewrap is missing', unconfined, 'off'],
  ])('offers it %s, taken with one Enter', async (_case, detectSandbox, expected) => {
    const h = harness({}, true)
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin })
    const stdout = h.io.stdout as PassThrough & { isTTY?: boolean; columns?: number }
    stdout.isTTY = true
    stdout.columns = 80
    const io: OnboardIo = { ...h.io, stdin, detectSandbox }

    const done = onboard({ yes: false, force: false }, io)
    const answers: Array<[RegExp, string]> = [
      [/model/i, '\n'],
      [/key/i, 'sk-test-key\r'],
      [/port/i, '\n'],
      [/owners/i, 'telegram:1\n'],
      [/workspace/i, '\n'],
      [/operator pages/i, '\n'],
      [/shell/i, '\n'],
    ]
    let seen = 0
    for (const [prompt, answer] of answers) {
      const deadline = Date.now() + 5_000
      for (;;) {
        const match = prompt.exec(h.stdoutText().slice(seen))
        if (match !== null) {
          seen += match.index + match[0].length
          break
        }
        if (Date.now() > deadline) throw new Error(`no prompt matching ${prompt} within 5 s: ${h.stdoutText()}`)
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      stdin.write(answer)
    }

    expect(readBack(await done).LOOPCLAW_HOST_TOOLS).toBe(expected)
  })
})
