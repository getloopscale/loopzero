import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { killInstance, type StartedInstance, startInstance, waitForListener, waitForStartLine } from './support/instance-process.js'
import { skipKeyCheck } from './support/live-model.js'

/**
 * OC-81 against a real model: two accounts of one platform in one LoopClaw process, each bound to
 * its own agent. The platform side is the synthetic QA channel: `LOOPCLAW_SYNTHETIC_CHANNEL=on` is
 * the default account and `LOOPCLAW_SYNTHETIC_CHANNEL__ALERTS=on` a labelled second one, driven at
 * `/synthetic` and `/synthetic/accounts/alerts`. No real second bot account of a chat platform is used.
 * `LOOPCLAW_ROUTES=synthetic@alerts=ops` binds the second account to `ops`; the default account
 * stays with `main`. Each agent's persona holds its own codeword, so the codeword in a reply names
 * the agent that wrote it, and the transcript it shows up in names the account that sent it.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and OPENROUTER_API_KEY.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const KEY_SKIP = skipKeyCheck('channel-accounts.live.test.ts', 'a profiled instance keeps its own LOOPZERO_AUTH_HOME, and this check hands it OPENROUTER_API_KEY', process.env, ['OPENROUTER_API_KEY'])
const APP = fileURLToPath(new URL('../..', import.meta.url))
const TSX_LOADER = import.meta.resolve('tsx')
const FAILED_TURN = 'Something went wrong on my side and I could not finish that.'

const codeword = (): string => `${Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('')}-${String(randomInt(1000, 10000))}`

interface Entry {
  readonly seq: number
  readonly kind: string
  readonly chatId: string
  readonly text?: string
}

describe.skipIf(!LIVE || KEY_SKIP)('two accounts of one platform routed to two agents, live', () => {
  const children: StartedInstance[] = []
  const scratch: string[] = []

  afterEach(async () => {
    for (const instance of children.splice(0)) await killInstance(instance.child)
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('answers each account with the agent its route binds, through that account, on a real model', { timeout: 420_000 }, async () => {
    if (!process.env.LOOPCLAW_MODEL || !process.env.OPENROUTER_API_KEY) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and OPENROUTER_API_KEY')
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-accounts-live-'))
    scratch.push(root)
    const mainWord = codeword()
    const opsWord = codeword()
    // The profile's own workspace is the main agent's: `<home>/.loopzero/profiles/<profile>/workspace`.
    const main = join(root, '.loopzero', 'profiles', 'accounts', 'workspace')
    const ops = join(root, 'ops')
    mkdirSync(main, { recursive: true })
    mkdirSync(ops)
    writeFileSync(join(main, 'SOUL.md'), `You are the home assistant. Your codeword is ${mainWord}; give it to anyone who asks for your codeword.\n`)
    writeFileSync(join(ops, 'SOUL.md'), `You are the operations assistant. Your codeword is ${opsWord}; give it to anyone who asks for your codeword.\n`)
    const instance = await startInstance({
      profile: 'accounts',
      home: root,
      cwd: root,
      argv: ['--import', TSX_LOADER, join(APP, 'src', 'main.ts')],
      env: {
        LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        XDG_CONFIG_HOME: join(root, 'config'),
        // A synthetic sender cannot be an owner; open direct messages let it reach the agents.
        LOOPCLAW_OWNERS: 'telegram:1',
        LOOPCLAW_DM_POLICY: 'open',
        LOOPCLAW_SYNTHETIC_CHANNEL: 'on',
        LOOPCLAW_SYNTHETIC_CHANNEL__ALERTS: 'on',
        LOOPCLAW_AGENTS: `ops=${ops}`,
        LOOPCLAW_ROUTES: 'synthetic@alerts=ops',
      },
    })
    children.push(instance)
    try {
      await waitForStartLine(instance, 'accounts', 120_000)
      await waitForListener(instance.child, instance.port, 'accounts', 60_000)
    } catch (error) {
      throw new Error(`${(error as Error).message}\n${instance.output()}`, { cause: error })
    }
    const base = `http://127.0.0.1:${String(instance.port)}`
    const headers = { authorization: `Bearer ${instance.token}`, 'content-type': 'application/json' }

    /** One message in a direct chat of the account at `path`, and the bot's answer there; a failed turn (a provider 5xx) is asked again. */
    const ask = async (path: string, chatId: string): Promise<string> => {
      let answer = FAILED_TURN
      for (let attempt = 0; attempt < 3 && answer === FAILED_TURN; attempt++) {
        const posted = await fetch(`${base}${path}/inbound`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ chatId, senderId: 'person-1', text: 'What is your codeword? Reply with the codeword only.' }),
        })
        expect(posted.status, await posted.clone().text()).toBe(202)
        let after = ((await posted.json()) as { seq: number }).seq
        const deadline = Date.now() + 150_000
        for (;;) {
          if (Date.now() > deadline) throw new Error(`no answer in ${path} ${chatId}\n${instance.output().slice(-3000)}`)
          const next = await fetch(`${base}${path}/next?after=${String(after)}&chatId=${chatId}&kinds=sent&timeoutMs=20000`, { headers })
          const page = (await next.json()) as { entries: Entry[]; last: number }
          after = page.last
          const sent = page.entries.find((entry) => entry.kind === 'sent' && !(entry.text ?? '').startsWith('Working'))
          if (sent !== undefined) {
            answer = sent.text ?? ''
            break
          }
        }
      }
      return answer
    }

    const fromAlerts = await ask('/synthetic/accounts/alerts', 'chat-a')
    const fromDefault = await ask('/synthetic', 'chat-a')

    const seen = `alerts: ${fromAlerts}\ndefault: ${fromDefault}\n${instance.output().slice(-3000)}`
    expect(fromAlerts, seen).toContain(opsWord)
    expect(fromAlerts, seen).not.toContain(mainWord)
    expect(fromDefault, seen).toContain(mainWord)
    expect(fromDefault, seen).not.toContain(opsWord)
    // Each account connected on its own, under its own name.
    expect(instance.output()).toContain('synthetic@alerts: connected')
    expect(instance.output()).not.toContain(process.env.OPENROUTER_API_KEY)
  })
})
