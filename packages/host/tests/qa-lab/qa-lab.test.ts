import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { GatewayRunner } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createBrowserAccess,
  createBrowserPairing,
  openBrowserSessionStore,
} from '../../src/browser-access/index.js'
import { checkScenarioFile, createQaLab, type QaLab } from '../../src/qa-lab/index.js'
import { createSyntheticChannel, type SyntheticChannel } from '../../src/synthetic-channel/index.js'

const TOKEN = 'qa-lab-test-token-0123456789'
const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function echo(channel: SyntheticChannel): Promise<void> {
  const runner = new GatewayRunner({
    adapters: [channel.adapter],
    handler: async (event, ctx) => {
      await ctx.reply(`you said ${event.text}`)
    },
  })
  cleanups.push(() => runner.stop())
  await runner.start()
}

const bearer = { authorization: `Bearer ${TOKEN}` }
const get = (lab: QaLab, path: string, headers: Record<string, string> = bearer) =>
  lab.handle(new Request(`http://lab.test${path}`, { headers }))
const post = (lab: QaLab, path: string, body: unknown, headers: Record<string, string> = bearer) =>
  lab.handle(
    new Request(`http://lab.test${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }),
  )

function labOf(
  channel: SyntheticChannel,
  extra: Partial<Parameters<typeof createQaLab>[0]> = {},
): QaLab {
  return createQaLab({
    channel,
    authorize: (request) => request.headers.get('authorization') === `Bearer ${TOKEN}`,
    scenarios: () =>
      checkScenarioFile({
        version: 1,
        scenarios: [
          {
            id: 'echo',
            title: 'Echoes',
            steps: [{ send: 'ping' }, { expect: { contains: 'you said ping', timeoutMs: 2000 } }],
          },
        ],
      }),
    ...extra,
  })
}

describe('createQaLab', () => {
  it('refuses the page and every API route without a credential, showing only a sign-in page', async () => {
    const lab = labOf(createSyntheticChannel())
    const page = await get(lab, '/qa-lab', {})
    expect(page?.status).toBe(401)
    const html = await page!.text()
    expect(html).toContain('Browser pairing is off')
    expect(html).not.toContain('Inject a message')
    for (const path of [
      '/qa-lab/app.js',
      '/qa-lab/api/next',
      '/qa-lab/api/scenarios',
      '/qa-lab/api/run',
    ])
      expect((await get(lab, path, {}))?.status, path).toBe(401)
    expect(
      (await post(lab, '/qa-lab/api/inbound', { chatId: 'c', senderId: 's', text: 'x' }, {}))
        ?.status,
    ).toBe(401)
    expect((await get(lab, '/qa-lab/app.css', {}))?.status).toBe(200)
    expect(await get(lab, '/elsewhere')).toBeUndefined()
  })

  it('serves the lab with a strict policy, injects a message and shows the transcript', async () => {
    const channel = createSyntheticChannel()
    await echo(channel)
    const lab = labOf(channel)
    const page = await get(lab, '/qa-lab/')
    expect(page?.status).toBe(200)
    expect(page?.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(await page!.text()).toContain('Inject a message')
    expect((await get(lab, '/qa-lab/app.js'))?.headers.get('content-type')).toBe(
      'text/javascript; charset=utf-8',
    )
    const sent = await post(lab, '/qa-lab/api/inbound', {
      chatId: 'lab-1',
      senderId: 'dana',
      text: 'hello',
    })
    expect(sent?.status).toBe(202)
    const { seq } = (await sent!.json()) as { seq: number }
    const next = (await (await get(
      lab,
      `/qa-lab/api/next?after=${seq}&timeoutMs=2000`,
    ))!.json()) as {
      entries: { kind: string; text: string }[]
    }
    expect(next.entries.find((entry) => entry.kind === 'sent')?.text).toBe('you said hello')
    expect(
      (await post(lab, '/qa-lab/api/inbound', { chatId: 'lab-1', senderId: 'dana' }))?.status,
    ).toBe(400)
  })

  it('lists the scenarios, runs them once at a time and reports each step', async () => {
    const channel = createSyntheticChannel()
    await echo(channel)
    const lab = labOf(channel)
    const listing = (await (await get(lab, '/qa-lab/api/scenarios'))!.json()) as {
      scenarios: unknown[]
    }
    expect(listing.scenarios).toEqual([{ id: 'echo', title: 'Echoes', steps: 2 }])
    expect((await post(lab, '/qa-lab/api/run', { scenarios: ['missing'] }))?.status).toBe(400)
    expect((await post(lab, '/qa-lab/api/run', { scenarios: ['echo'] }))?.status).toBe(202)
    expect((await post(lab, '/qa-lab/api/run', {}))?.status).toBe(409)
    const deadline = Date.now() + 5000
    while (lab.runState().state === 'running' && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20))
    const state = (await (await get(lab, '/qa-lab/api/run'))!.json()) as {
      state: string
      report: { ok: boolean; passed: number }
    }
    expect(state).toMatchObject({ state: 'idle', report: { ok: true, passed: 1 } })
  })

  it('lets in a browser holding a session from loopzero-host/browser-access', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qa-lab-access-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const sessions = openBrowserSessionStore({ file: join(dir, 'sessions.json') })
    const pairing = createBrowserPairing({ sessions })
    const access = createBrowserAccess({ basePath: '/qa-lab', sessions, pairing })
    const lab = labOf(createSyntheticChannel(), { access })
    const signIn = await get(lab, '/qa-lab', {})
    expect(await signIn!.text()).toContain('/qa-lab/access/pair')
    const started = await lab.handle(
      new Request('http://lab.test/qa-lab/access/pair', { method: 'POST' }),
    )
    expect(started?.status).toBe(201)
    const pairingCookie = started!.headers.get('set-cookie')!.split(';')[0]!
    const { code } = (await started!.json()) as { code: string }
    expect(pairing.approve(code)).toMatchObject({ ok: true })
    const claimed = await lab.handle(
      new Request('http://lab.test/qa-lab/access/pair/claim', {
        method: 'POST',
        headers: { cookie: pairingCookie },
      }),
    )
    expect(claimed?.status).toBe(200)
    const sessionCookie = claimed!.headers.get('set-cookie')!.split(';')[0]!
    const page = await get(lab, '/qa-lab', { cookie: sessionCookie })
    expect(page?.status).toBe(200)
    expect((await get(lab, '/qa-lab/api/scenarios', { cookie: sessionCookie }))?.status).toBe(200)
  })
})
