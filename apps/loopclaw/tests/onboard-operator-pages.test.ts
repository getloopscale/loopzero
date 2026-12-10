import { PassThrough } from 'node:stream'

import { afterEach, describe, expect, it } from 'vitest'

import { parseOnboard } from '../src/cli-args.js'
import { readAdminRpcSetting } from '../src/control-plane/admin-rpc-route.js'
import { type OnboardIo, onboard } from '../src/onboard.js'
import { FLAGS, cleanScratch, harness, readBack } from './support/onboard-harness.js'

/**
 * Onboarding offers the WebChat's operator pages (getloopscale/loopzero#55). On 2026-12-09 the 14
 * pages answered "The admin RPC is off" on a fresh install, and onboard neither set
 * LOOPCLAW_ADMIN_RPC nor asked.
 */

afterEach(cleanScratch)

describe('onboard and the operator pages', () => {
  it('turns them on with --yes --operator-pages', async () => {
    const h = harness()

    const written = readBack(await onboard({ ...FLAGS, operatorPages: true }, h.io))

    expect(readAdminRpcSetting(written)).toBe(true)
  })

  it('leaves them off with --yes and no --operator-pages', async () => {
    const h = harness()

    const written = readBack(await onboard(FLAGS, h.io))

    expect(readAdminRpcSetting(written)).toBe(false)
  })

  it('reads --operator-pages from the command line', () => {
    expect(parseOnboard(['--yes', '--operator-pages']).operatorPages).toBe(true)
    expect(parseOnboard(['--yes']).operatorPages).toBe(false)
  })

  it('turns them on with one Enter in the interactive flow', async () => {
    const h = harness({}, true)
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin })
    const stdout = h.io.stdout as PassThrough & { isTTY?: boolean; columns?: number }
    stdout.isTTY = true
    stdout.columns = 80
    const io: OnboardIo = { ...h.io, stdin }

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

    expect(readAdminRpcSetting(readBack(await done))).toBe(true)
  })

  it('says how to open the WebChat once the file is written', async () => {
    const h = harness()

    await onboard(FLAGS, h.io)

    expect(h.stdoutText()).toContain('loopclaw open')
  })
})
