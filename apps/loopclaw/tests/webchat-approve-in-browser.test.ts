/**
 * Added in getloopscale/loopzero#52 and #54: a shell command of the owner's WebChat chat waits for
 * the owner's answer in the browser. On 2026-12-09 the WebChat had no tool, and a command could not be
 * approved from the web at all; OpenClaw ran `node --version` from its web chat after "Allow once".
 *
 * Over the real SDK, a model stub that asks for `shell_exec`, and the shell in bubblewrap: what the
 * stub is sent after the answer is the proof the command ran, or did not.
 */
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createJsonlLedger } from 'loopzero-agents/auth'
import { Agent } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { makeHostToolsWorkspace } from './host-tools-workspace.js'
import { type ModelStub, startModelStub } from './model-stub.js'

const WEBCHAT_TOKEN = 'webchat-token-value-0123456789abcdef'
const CONTROL_TOKEN = 'control-token-value-0123456789abcdef'

const running: RunningLoopClaw[] = []
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.sessions.disposeAll()
    await app.close()
  }
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const enforced = () => ({ ok: true as const, bin: '/usr/bin/bwrap' })

const RUN_NODE = [
  { toolCalls: [{ name: 'shell_exec', args: { command: 'node --version' } }] },
  { text: 'done' },
]

async function start(turns = 1, autoReviewModel?: (prompt: string) => Promise<string>) {
  const handle = makeHostToolsWorkspace()
  cleanups.push(() => handle.remove())
  const workspace = realpathSync(handle.path)
  const stub = await startModelStub(Array.from({ length: turns }, () => RUN_NODE).flat())
  cleanups.push(() => stub.close())
  const app = await startLoopClaw({
    env: {
      ...OPEN_DMS,
      LOOPCLAW_MODEL: 'lmstudio/stub',
      OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_STATE_DIR: join(workspace, 'state'),
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_TOOL_PROFILE: 'coding',
      LOOPCLAW_HOST_TOOLS: 'on',
    },
    cwd: workspace,
    toolDeps: { detect: enforced, warn: () => undefined },
    agentFactory: () => {
      throw new Error('a WebChat turn built a /control agent')
    },
    getOrCreate: (id, options) =>
      Agent.getOrCreate(id, { ...options, model: { id: 'lmstudio/stub', url: stub.url } }),
    builders: fakeBuilders().builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
    webchatAssetsDir: mkdtempSync(join(tmpdir(), 'loopclaw-approve-assets-')),
    ...(autoReviewModel === undefined ? {} : { autoReviewModel }),
  })
  running.push(app)
  await app.loop.ready
  const base = `http://127.0.0.1:${app.address().port}`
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
  const owner = {
    cookie: signedIn.headers.getSetCookie()[0]!.split(';')[0]!,
    'sec-fetch-site': 'same-origin',
  }
  return { base, stub, owner, state: join(workspace, 'state') }
}

/** Ask the owner's chat to run the command; the answer resolves once the turn ended. */
function ask(base: string, owner: Record<string, string>, composer?: unknown): Promise<string> {
  return post(base, owner, composer).then((response) => response.text())
}

function post(
  base: string,
  headers: Record<string, string>,
  composer?: unknown,
  id: string = randomUUID(),
): Promise<Response> {
  return fetch(`${base}/webchat/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({
      message: 'run node --version',
      id,
      ...(composer === undefined ? {} : { composer }),
    }),
  })
}

async function waitingCommand(
  base: string,
  owner: Record<string, string>,
): Promise<{ id: string; command: string }> {
  let found: { id: string; command: string } | undefined
  await vi.waitFor(
    async () => {
      const listed = (await (
        await fetch(`${base}/webchat/approvals`, { headers: owner })
      ).json()) as { pending: { id: string; command: string }[] }
      found = listed.pending[0]
      expect(found).toBeDefined()
    },
    { timeout: 15_000, interval: 100 },
  )
  return found!
}

const answer = (base: string, owner: Record<string, string>, id: string, decision: string) =>
  fetch(`${base}/webchat/approvals/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...owner },
    body: JSON.stringify({ answer: decision }),
  })

/** What the shell call returned to the model, from the stub's second request. */
const toolResult = (stub: ModelStub): string =>
  ((stub.requests[1]?.messages ?? []) as { role: string; content: unknown }[])
    .filter((message) => message.role === 'tool')
    .map((message) => JSON.stringify(message.content))
    .join('\n')

describe('a shell command approved from the browser', () => {
  it('waits in the owner browser and runs once approved', async () => {
    const { base, stub, owner } = await start()
    const turn = ask(base, owner)

    const waiting = await waitingCommand(base, owner)
    const answered = await answer(base, owner, waiting.id, 'once')
    await turn

    expect(waiting.command).toBe('node --version')
    expect(answered.status).toBe(204)
    expect(toolResult(stub)).toContain(process.version)
  }, 30_000)

  it('does not run a denied command', async () => {
    const { base, stub, owner } = await start()
    const turn = ask(base, owner)

    await answer(base, owner, (await waitingCommand(base, owner)).id, 'deny')
    await turn

    expect(toolResult(stub)).not.toContain(process.version)
    expect(toolResult(stub)).toContain('refused')
  }, 30_000)

  it('keeps the waiting commands from a tab holding only the WebChat token', async () => {
    const { base } = await start()

    const listed = await fetch(`${base}/webchat/approvals`, {
      headers: { authorization: `Bearer ${WEBCHAT_TOKEN}` },
    })

    expect(listed.status).toBe(401)
  })

  it('lets the control token list them, as the Approvals page does with a typed token', async () => {
    const { base } = await start()

    const listed = await fetch(`${base}/webchat/approvals`, {
      headers: { authorization: `Bearer ${CONTROL_TOKEN}` },
    })

    expect(listed.status).toBe(200)
  })
})

/** The composer's permission mode (getloopscale/loopzero#56): `full` is `/elevated on` for the chat. */
describe('the permission mode of the owner chat', () => {
  it('runs a command with no question in full access', async () => {
    const { base, stub, owner } = await start()

    await ask(base, owner, { permission: 'full' })

    expect(toolResult(stub)).toContain(process.version)
  }, 30_000)

  it('asks again once the chat is back on ask', async () => {
    const { base, owner } = await start(2)
    const chat = randomUUID()
    await post(base, owner, { permission: 'full' }, chat).then((response) => response.text())

    const turn = post(base, owner, { permission: 'ask' }, chat).then((response) => response.text())
    const waiting = await waitingCommand(base, owner)
    await answer(base, owner, waiting.id, 'deny')
    await turn

    expect(waiting.command).toBe('node --version')
  }, 30_000)

  it('refuses the mode from a tab holding only the WebChat token', async () => {
    const { base, stub } = await start()

    const response = await post(
      base,
      { authorization: `Bearer ${WEBCHAT_TOKEN}` },
      { permission: 'full' },
    )

    expect(response.status).toBe(400)
    expect(stub.requests).toEqual([])
  })

  it('offers the modes to the owner browser only', async () => {
    const { base, owner } = await start()
    const read = async (headers: Record<string, string>) =>
      (
        (await (await fetch(`${base}/webchat/overview`, { headers })).json()) as {
          composer: { permissions: string[] }
        }
      ).composer.permissions

    expect(await read(owner)).toEqual(['default', 'read-only', 'ask', 'auto-review', 'full'])
    expect(await read({ authorization: `Bearer ${WEBCHAT_TOKEN}` })).toEqual([])
  })
})

/** The three modes added after OpenClaw's composer (getloopscale/loopzero#77). */
describe('read-only, auto review and the instance default', () => {
  it('refuses the shell in read-only mode without asking anyone', async () => {
    const { base, stub, owner } = await start()

    await ask(base, owner, { permission: 'read-only' })

    expect(toolResult(stub)).toContain('read-only mode')
    expect(toolResult(stub)).not.toContain(process.version)
  }, 30_000)

  it('lets the reviewer deny a command, tells the agent why and records the reviewer', async () => {
    const prompts: string[] = []
    const { base, stub, owner, state } = await start(1, async (prompt) => {
      prompts.push(prompt)
      return 'deny: the request did not ask to run anything'
    })

    await ask(base, owner, { permission: 'auto-review' })

    expect(toolResult(stub)).toContain('the request did not ask to run anything')
    expect(prompts[0]).toContain('<request>run node --version</request>')
    expect(prompts[0]).toContain('<command>node --version</command>')
    const records = await createJsonlLedger(state).read()
    expect(records.at(-1)).toMatchObject({ allowed: false, decidedBy: 'reviewer', tool: 'shell_exec' })
  }, 30_000)

  it('runs the command the reviewer allows', async () => {
    const { base, stub, owner } = await start(1, async () => 'allow: it prints the Node version')

    await ask(base, owner, { permission: 'auto-review' })

    expect(toolResult(stub)).toContain(process.version)
  }, 30_000)

  it('returns a chat from full access to the instance default, which asks', async () => {
    const { base, owner } = await start(2)
    const chat = randomUUID()
    await post(base, owner, { permission: 'full' }, chat).then((response) => response.text())

    const turn = post(base, owner, { permission: 'default' }, chat).then((response) => response.text())
    const waiting = await waitingCommand(base, owner)
    await answer(base, owner, waiting.id, 'deny')
    await turn

    expect(waiting.command).toBe('node --version')
  }, 30_000)
})
