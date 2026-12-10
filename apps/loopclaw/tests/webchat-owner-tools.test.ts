/**
 * The owner's tools in the WebChat (getloopscale/loopzero#52). On 2026-12-09 a WebChat turn never got
 * a tool, so "run node --version" was refused even with host tools on. A browser signed in as the
 * owner now opens the chat with the owner's tool profile, as the owner's direct chat on a channel
 * does; a tab holding only the WebChat token keeps getting none.
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AgentOptions } from 'loopzero-sdk'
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
  const opened: AgentOptions[] = []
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
    getOrCreate: async (_id, options) => {
      opened.push(options)
      return Object.assign(new FakeAgent({ frames: [assistant('ok'), finished()] }), {
        dispose: async () => undefined,
      }) as never
    },
    builders: fakeBuilders().builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
    webchatAssetsDir: mkdtempSync(join(tmpdir(), 'loopclaw-owner-tools-assets-')),
  })
  running.push(app)
  await app.loop.ready
  const base = `http://127.0.0.1:${app.address().port}`
  return { base, opened }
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

async function chat(base: string, headers: Record<string, string>, id: string): Promise<void> {
  const response = await fetch(`${base}/webchat/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    body: JSON.stringify({ message: 'run node --version', id }),
  })
  expect(response.status).toBe(200)
  await response.text()
}

const toolNames = (options: AgentOptions | undefined): string[] =>
  (options?.tools ?? []).map((tool) => tool.name)

describe("the owner's tools in the WebChat", () => {
  it("opens a signed-in owner's chat with the owner's tool profile", async () => {
    const { base, opened } = await start()

    await chat(base, { cookie: await ownerCookie(base) }, 'owner-chat')

    expect(toolNames(opened.at(-1))).toEqual(expect.arrayContaining(['read_file', 'list_dir']))
  })

  it('gives the owner the shell when host tools are on and no profile is set', async () => {
    // loopclaw 0.5.2 from npm, 2026-12-10: LOOPCLAW_HOST_TOOLS=on without LOOPCLAW_TOOL_PROFILE left
    // the owner's chat with no tool at all, and the agent answered that it had no terminal.
    const { base, opened } = await start(null)

    await chat(base, { cookie: await ownerCookie(base) }, 'owner-chat')

    expect(toolNames(opened.at(-1))).toEqual(
      expect.arrayContaining(['shell_exec', 'write_file', 'read_file']),
    )
  })

  it("gives that chat the owner's shell, behind the exec approval gate", async () => {
    const { base, opened } = await start()

    await chat(base, { cookie: await ownerCookie(base) }, 'owner-chat')

    expect(toolNames(opened.at(-1))).toContain('shell_exec')
    const plugins = opened.at(-1)?.plugins
    expect(
      (Array.isArray(plugins) ? plugins : []).map((plugin: { name?: string }) => plugin.name),
    ).toContain('loopclaw-exec-approval')
  })

  it('opens a chat of a tab holding only the WebChat token with no tool', async () => {
    const { base, opened } = await start()

    await chat(base, { authorization: `Bearer ${WEBCHAT_TOKEN}` }, 'token-chat')

    expect(
      toolNames(opened.at(-1)).filter((name) =>
        ['read_file', 'list_dir', 'shell_exec'].includes(name),
      ),
    ).toEqual([])
  })
})
