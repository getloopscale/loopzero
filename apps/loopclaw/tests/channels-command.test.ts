/** OC-137: every `loopclaw <command>` an operational skill tells the agent to run exists, and `channels` reports each platform. */
import { describe, expect, it } from 'vitest'

import { COMMAND_NAMES, runCli } from '../src/cli.js'
import { custodianSkills } from '../src/skills/custodian.js'
import { harness } from './support/cli-harness.js'

describe('loopclaw channels', () => {
  it('is among the commands, like every command a custodian skill names', () => {
    const named = custodianSkills().flatMap((skill) => [...JSON.stringify(skill).matchAll(/`loopclaw ([a-z-]+)/g)].map((match) => match[1]))
    expect(named).toContain('channels')
    for (const name of named) expect(COMMAND_NAMES).toContain(name)
  })

  it('lists a configured platform and names what a missing one needs, never a value', async () => {
    const h = harness()
    const code = await runCli(['channels'], { ...h.io, env: { ...h.io.env, LOOPCLAW_TELEGRAM_TOKEN: 'secret-token-value' } })
    expect(code).toBe(0)
    expect(h.stdout()).toMatch(/^telegram: configured$/m)
    expect(h.stdout()).toMatch(/^discord: not configured \(missing [A-Z_, ]+\)$/m)
    expect(h.stdout()).not.toContain('secret-token-value')
  })

  it('exits 3 when no platform is configured, and 2 on an argument', async () => {
    const none = harness()
    expect(await runCli(['channels'], none.io)).toBe(3)
    const extra = harness()
    expect(await runCli(['channels', 'now'], extra.io)).toBe(2)
  })
})
