import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { runCli } from '../../src/cli.js'
import {
  openCloudflareVisitorAccess,
  startCloudflareVisitorSweeper,
} from '../../src/webchat/cloudflare-visitors.js'
import { isGranted, visitorsPath } from '../../src/webchat/visitors.js'
import { cleanScratch, harness } from '../support/cli-harness.js'

/**
 * OC-151 against a real Cloudflare account: `loopclaw visitors` grants, revokes and expires a
 * visitor's email in the Access policy of a real self-hosted application, and each step is read back
 * from Cloudflare's API, not from LoopClaw's own file.
 *
 * Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_CLOUDFLARE=1 and the four variables the command
 * needs. The token needs only "Access: Apps and Policies Write" on the account; it is never printed.
 * Every email used is a fresh address under example.com, and the managed policy is removed with the
 * last grant, so the application ends as it started.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_CLOUDFLARE === '1'
const VARIABLES = [
  'CLOUDFLARE_API_TOKEN',
  'LOOPCLAW_CLOUDFLARE_ACCOUNT_ID',
  'LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID',
  'LOOPCLAW_VISITOR_URL',
] as const
const configured = VARIABLES.every((name) => (process.env[name] ?? '').trim() !== '')
const TOKEN = (process.env.CLOUDFLARE_API_TOKEN ?? '').trim()
const ACCOUNT = (process.env.LOOPCLAW_CLOUDFLARE_ACCOUNT_ID ?? '').trim()
const APP = (process.env.LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID ?? '').trim()

const states: string[] = []
afterAll(() => {
  cleanScratch()
  for (const dir of states) rmSync(dir, { recursive: true, force: true })
})

async function cloudflare(path: string): Promise<unknown> {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/access${path}`,
    {
      headers: { authorization: `Bearer ${TOKEN}` },
    },
  )
  const body = (await response.json()) as { success: boolean; result: unknown; errors: unknown }
  if (!body.success) throw new Error(`GET ${path}: ${JSON.stringify(body.errors)}`)
  return body.result
}

/** The emails the application's policies let in, as Cloudflare reports them now. */
async function admittedEmails(): Promise<string[]> {
  const app = (await cloudflare(`/apps/${APP}`)) as { policies?: Array<{ id: string }> }
  const emails: string[] = []
  for (const { id } of app.policies ?? []) {
    const policy = (await cloudflare(`/policies/${id}`)) as {
      include?: Array<{ email?: { email: string } }>
    }
    for (const rule of policy.include ?? [])
      if (rule.email !== undefined) emails.push(rule.email.email)
  }
  return emails
}

function instance() {
  const h = harness()
  const stateDir = mkdtempSync(join(tmpdir(), 'cf-visitors-live-'))
  states.push(stateDir)
  const env = {
    ...h.io.env,
    LOOPCLAW_STATE_DIR: stateDir,
    ...Object.fromEntries(VARIABLES.map((name) => [name, process.env[name]!])),
  }
  return { h, env, io: { ...h.io, env } }
}

const visitor = () => `visitor-${randomBytes(4).toString('hex')}@example.com`

describe.skipIf(!LIVE || !configured)(
  'loopclaw visitors against a real Cloudflare Access application (OC-151)',
  () => {
    it(
      'grants a visitor into the Access policy, lists them and revokes them out of it',
      { timeout: 120_000 },
      async () => {
        const { h, env, io } = instance()
        const email = visitor()

        expect(
          await runCli(['visitors', 'grant', email, '--for', '12h', '--note', 'Live check'], io),
          h.stderr(),
        ).toBe(0)
        expect(await admittedEmails()).toContain(email)
        expect(h.stdout()).toContain(
          `You have visitor access to ${process.env.LOOPCLAW_VISITOR_URL ?? ''} until`,
        )
        expect(isGranted(visitorsPath(env), email)).toBe(true)

        expect(await runCli(['visitors', 'list'], io), h.stderr()).toBe(0)
        expect(h.stdout()).toContain(email)

        expect(await runCli(['visitors', 'revoke', email], io), h.stderr()).toBe(0)
        expect(await admittedEmails()).not.toContain(email)
        expect(isGranted(visitorsPath(env), email)).toBe(false)
        expect(h.stdout() + h.stderr()).not.toContain(TOKEN)
      },
    )

    it(
      'has the instance sweep an expired visitor out of the Access policy',
      { timeout: 120_000 },
      async () => {
        const { h, env, io } = instance()
        const email = visitor()
        expect(await runCli(['visitors', 'grant', email, '--for', '1m'], io), h.stderr()).toBe(0)
        expect(await admittedEmails()).toContain(email)

        const lines: string[] = []
        const realNow = Date.now
        Date.now = () => realNow() + 2 * 60_000
        try {
          const access = await openCloudflareVisitorAccess(env, io.homeDir)
          const sweeper = await startCloudflareVisitorSweeper(access!, (line) => lines.push(line))
          await sweeper.stop()
        } finally {
          Date.now = realNow
        }

        expect(lines).toEqual([`loopclaw: visitor access expired for ${email}`])
        expect(await admittedEmails()).not.toContain(email)
      },
    )
  },
)
