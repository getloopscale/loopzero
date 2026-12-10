/**
 * The agent is told when the owner changes a chat's permission mode in the WebChat composer. On
 * 2026-12-10, with loopclaw 0.6.0, a chat moved from read-only to auto review "corrected" an answer
 * that had been right under read-only, because nothing told the agent the mode had changed.
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { assistant, FakeAgent, finished } from './fakes.js'
import { makeHostToolsWorkspace } from './host-tools-workspace.js'

const WEBCHAT_TOKEN = 'webchat-token-value-0123456789abcdef'
const CONTROL_TOKEN = 'control-token-value-0123456789abcdef'

const running: RunningLoopClaw[] = []
const cleanups: (() => void)[] = []
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.loop.stopAll()
    await app.close()
  }
  for (const cleanup of cleanups.splice(0)) cleanup()
})

/** A sandbox the tool settings take as enforced, as the other host-tools tests do. */
const enforced = () => ({ ok: true as const, bin: '/usr/bin/bwrap' })

async function start(profile: string | null = 'coding') {
  const handle = makeHostToolsWorkspace()
  cleanups.push(() => handle.remove())
  const workspace = realpathSync(handle.path)
  const agents: FakeAgent[] = []
  const app = await startLoopClaw({
    env: {
      ...OPEN_DMS,
      LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      // Outside /tmp and outside the tool root, as LOOPCLAW_HOST_TOOLS=on requires.
      LOOPCLAW_STATE_DIR: join(workspace, 'state'),
      LOOPCLAW_WORKSPACE: workspace,
      ...(profile === null ? {} : { LOOPCLAW_TOOL_PROFILE: profile }),
      LOOPCLAW_HOST_TOOLS: 'on',
    },
    cwd: workspace,
    toolDeps: { detect: enforced, warn: () => undefined },
    agentFactory: () => new FakeAgent({ frames: [assistant('control')] }),
    getOrCreate: async () => {
      const agent = Object.assign(new FakeAgent({ frames: [assistant('ok'), finished()] }), {
        dispose: async () => undefined,
      })
      agents.push(agent)
      return agent as never
    },
    builders: fakeBuilders().builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
    webchatAssetsDir: mkdtempSync(join(tmpdir(), 'loopclaw-mode-note-assets-')),
  })
  running.push(app)
  await app.loop.ready
  const base = `http://127.0.0.1:${app.address().port}`
  return { base, sent: () => agents.flatMap((agent) => agent.sent) }
}

/** The session cookie of a browser signed in through a sign-in link the owner minted. */
async function ownerCookie(base: string): Promise<string> {
  const minted = await fetch(`${base}/control/browsers/link`, {
    method: 'POST',
    headers: { authorization: `Bearer ${CONTROL_TOKEN}` },
  })
  const { ticket } = (await minted.json()) as { ticket: string }
  const signedIn = await fetch(`${base}/webchat/access/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ ticket }),
  })
  return signedIn.headers.getSetCookie()[0]!.split(';')[0]!
}


async function say(base: string, cookie: string, message: string, permission: string): Promise<void> {
  const response = await fetch(`${base}/webchat/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', cookie },
    body: JSON.stringify({ message, id: 'mode-chat', composer: { permission } }),
  })
  expect(response.status).toBe(200)
  await response.text()
}

describe("a change of the chat's permission mode", () => {
  it('reaches the agent with the message that comes in the new mode', async () => {
    const { base, sent } = await start()
    const cookie = await ownerCookie(base)
    await say(base, cookie, 'first question', 'read-only')

    await say(base, cookie, 'second question', 'auto-review')

    const second = sent().find((text) => text.startsWith('second question'))
    expect(second).toContain('from read-only to auto-review')
  })

  it('leaves a message alone while the mode stays', async () => {
    const { base, sent } = await start()
    const cookie = await ownerCookie(base)
    await say(base, cookie, 'first question', 'ask')

    await say(base, cookie, 'second question', 'ask')

    expect(sent().find((text) => text.startsWith('second question'))).toBe('second question')
  })
})
