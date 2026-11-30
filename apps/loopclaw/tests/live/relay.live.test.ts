/**
 * OC-14: two LoopClaw processes exchange a message through a third one that serves the relay
 * mailbox, on a real model.
 *
 * Each of the two trusts the other's public key (`LOOPCLAW_RELAY_PEERS`). The owner of the first
 * asks its agent to send a phrase to the second; the relay's mailbox file then holds the message
 * and not the phrase; the owner of the second asks its agent what waits and gets the phrase. Runs
 * only with LOOPCLAW_LIVE=1; with it, a missing model or key fails naming it.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { RelayState } from '../../src/relay/relay-state.js'
import { runControlTurn } from './support/control-turn.js'
import { ENTRY, killInstance, startInstance, type StartedInstance, waitForListener, waitForStartLine } from './support/instance-process.js'
import { throwUnlessFinished } from './support/turn-failed.js'

const LIVE = process.env.LOOPCLAW_LIVE === '1'
const LIVE_TIMEOUT_MS = 400_000

function fixtureEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const variable of ['LOOPCLAW_MODEL', 'LOOPZERO_API_KEY', 'OPENROUTER_API_KEY']) {
    const value = process.env[variable]
    if (value !== undefined && value !== '') env[variable] = value
  }
  if (env.LOOPCLAW_MODEL === undefined) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  if ((env.LOOPZERO_API_KEY ?? env.OPENROUTER_API_KEY) === undefined) throw new Error('LOOPCLAW_LIVE=1 needs LOOPZERO_API_KEY or OPENROUTER_API_KEY')
  if (!existsSync(ENTRY)) throw new Error(`${ENTRY} is missing: run pnpm --filter loopclaw run build`)
  return { ...env, LOOPCLAW_OWNERS: 'telegram:owner', LOOPCLAW_DM_POLICY: 'allowlist', LOOPCLAW_MDNS: 'off' }
}

const workspaceOf = (home: string, profile: string): string => join(home, '.loopzero', 'profiles', profile, 'workspace')

/** The public key the instance of `profile` will have: its identity file is written here, before it starts. */
async function publicKeyOf(home: string, profile: string): Promise<string> {
  return (await RelayState.load(join(workspaceOf(home, profile), '.loopclaw', 'relay.json'), new Map())).publicKey
}

describe.skipIf(!LIVE)('the relay mailbox between two LoopClaw instances', () => {
  const children: StartedInstance[] = []
  const scratch: string[] = []

  function temp(name: string): string {
    const dir = mkdtempSync(join(tmpdir(), `loopclaw-relay-${name}-`))
    scratch.push(dir)
    return dir
  }

  afterEach(async () => {
    for (const instance of children.splice(0)) await killInstance(instance.child)
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  async function start(profile: string, home: string, cwd: string, env: Record<string, string>): Promise<StartedInstance> {
    const instance = await startInstance({ profile, home, cwd, env })
    children.push(instance)
    await waitForStartLine(instance, profile)
    await waitForListener(instance.child, instance.port, profile)
    return instance
  }

  it('a phrase one instance sends reaches the other through a relay that holds only ciphertext, for OC-14', { timeout: LIVE_TIMEOUT_MS }, async () => {
    const env = fixtureEnv()
    const cwd = temp('cwd')
    const homes = { relay: temp('home-relay'), ada: temp('home-ada'), bob: temp('home-bob') }
    const relayToken = randomBytes(24).toString('base64url')
    const keys = { ada: await publicKeyOf(homes.ada, 'ada'), bob: await publicKeyOf(homes.bob, 'bob') }

    const relay = await start('relay', homes.relay, cwd, { ...env, LOOPCLAW_RELAY_TOKEN: relayToken })
    const client = { ...env, LOOPCLAW_RELAY_URL: `http://127.0.0.1:${relay.port}`, LOOPCLAW_RELAY_CLIENT_TOKEN: relayToken }
    const ada = await start('ada', homes.ada, cwd, { ...client, LOOPCLAW_RELAY_PEERS: `bob=${keys.bob}` })
    const bob = await start('bob', homes.bob, cwd, { ...client, LOOPCLAW_RELAY_PEERS: `ada=${keys.ada}` })
    expect(ada.output()).toContain(`relay: public key ${keys.ada}`)

    const phrase = `copper heron ${randomBytes(4).toString('hex')}`
    const sent = await runControlTurn(
      ada.port,
      ada.token,
      `Make exactly one call to the relay_send tool with peer "bob" and this exact message: "${phrase}". Then reply with what the tool returned.`,
      180_000,
    )
    throwUnlessFinished(sent, ada.output(), [ada.token, relayToken])
    expect(sent.text).toContain('sent to bob')

    const mailbox = readFileSync(join(workspaceOf(homes.relay, 'relay'), '.loopclaw', 'relay-mailbox-v2.json'), 'utf8')
    expect(mailbox).toContain(keys.bob)
    expect(mailbox).not.toContain(phrase)

    const received = await runControlTurn(
      bob.port,
      bob.token,
      'Make exactly one call to the relay_receive tool. Then reply with the exact text it returned.',
      180_000,
    )
    throwUnlessFinished(received, bob.output(), [bob.token, relayToken])
    expect(received.text).toContain(phrase)
    expect(received.text).toContain('ada')

    const refused = await fetch(`http://127.0.0.1:${relay.port}/relay/take`, {
      method: 'POST',
      headers: { authorization: `Bearer wrong-${relayToken}`, 'content-type': 'application/json' },
      body: '{}',
    })
    expect(refused.status).toBe(401)
    for (const instance of [relay, ada, bob]) expect(instance.output()).not.toContain(relayToken)
  })
})
