/**
 * The Slack channel history of the knowledge store through `startLoopClaw` (OC-121): once the
 * Slack account has started, LoopClaw reads the history of the channels the bot is in through the
 * adapter's own Bolt client (`getApp().client`), hands it to the scribe, and keeps a cursor so the
 * next start reads only what came after.
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SlackHistoryClient } from 'loopzero-agents/tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'

import { startLoopClaw } from '../src/composition.js'
import type { RunningLoopClaw } from '../src/composition.js'
import type { GenerateObject } from '../src/workflows/triage-workflow.js'
import { capturingStream, fakeBuilders, noAgent } from './composition-fixtures.js'
import { FakeAdapter, waitFor } from './fakes.js'

const running: RunningLoopClaw[] = []
const roots: string[] = []
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.loop.stopAll()
    await app.sessions.disposeAll()
    await app.close()
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

/** A Slack adapter whose Bolt client answers `users.conversations` and `conversations.history` from a fixed channel. */
class SlackWithHistory extends FakeAdapter {
  readonly historyCalls: { channel: string; oldest?: string; latest?: string }[] = []
  constructor(private readonly items: { ts: string; user?: string; text: string; bot_id?: string }[]) {
    super('slack')
  }
  getBotUserId(): string {
    return 'UBOT'
  }
  getApp(): { client: SlackHistoryClient } {
    return {
      client: {
        users: { conversations: () => Promise.resolve({ channels: [{ id: 'C042' }] }) },
        conversations: {
          history: (args) => {
            this.historyCalls.push(args)
            const messages = this.items
              .filter((item) => args.oldest === undefined || Number(item.ts) > Number(args.oldest))
              .sort((a, b) => Number(b.ts) - Number(a.ts))
            return Promise.resolve({ messages, has_more: false })
          },
        },
      },
    }
  }
}

/** A JSON-only model call that records the fact each channel window states. */
function windowModel(prompts: string[]): GenerateObject {
  return <T extends z.ZodType>(prompt: string, schema: T): Promise<z.infer<T>> => {
    prompts.push(prompt)
    const facts = prompt.includes('billing moves to Postgres')
      ? [{ entity: 'Billing service', entity_kind: 'project', statement: 'The billing service moves to Postgres.', excerpt: 'billing moves to Postgres', duplicate_of: '', replaces: '', claim_kind: 'fact', held_by: '' }]
      : []
    return Promise.resolve(schema.parse({ facts, commitments: [] }))
  }
}

async function start(workspace: string, state: string, slack: SlackWithHistory, prompts: string[]): Promise<RunningLoopClaw> {
  const { builders } = fakeBuilders({ slack })
  const app = await startLoopClaw({
    env: {
      LOOPCLAW_PORT: '0',
      LOOPCLAW_MODEL: 'test-model',
      LOOPCLAW_DM_POLICY: 'open',
      LOOPCLAW_OWNERS: 'telegram:751',
      LOOPCLAW_MEMORY: 'off',
      // Assembled at run time so no key-shaped literal sits in the source; no model is called.
      OPENROUTER_API_KEY: ['sk', 'stub', 'history', 'only'].join('-'),
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_TELEGRAM_TOKEN: 'telegram-token-value',
      LOOPCLAW_SLACK_BOT_TOKEN: 'slack-bot-token-value',
      LOOPCLAW_SLACK_APP_TOKEN: 'slack-app-token-value',
      LOOPCLAW_KNOWLEDGE: 'on',
      LOOPCLAW_KNOWLEDGE_SLACK: 'on',
      LOOPCLAW_KNOWLEDGE_SLACK_IDLE_MS: '50',
    },
    agentFactory: () => {
      throw new Error('the /control factory must not build a chat agent')
    },
    triggerAgentFactory: () => Promise.resolve(noAgent()),
    generateObject: windowModel(prompts),
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
  })
  running.push(app)
  await app.loop.ready
  return app
}

describe('the Slack channel history through startLoopClaw', () => {
  it('reads the history of the channels the bot is in once, and a restart reads only what came after', { timeout: 30_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-slack-history-'))
    roots.push(root)
    const workspace = join(root, 'workspace')
    const state = join(root, 'state')
    mkdirSync(workspace)
    mkdirSync(state)
    vi.stubEnv('HOME', state)
    const cursorFile = join(workspace, '.loopclaw', 'knowledge', 'slack-history-cursors.json')
    // An hour ago, inside the default reach of the first read.
    const base = Math.floor(Date.now() / 1000) - 3600
    const tsOf = (offset: number): string => `${String(base + offset)}.000100`
    const items = [
      { ts: tsOf(0), user: 'U7', text: 'heads up: billing moves to Postgres next sprint' },
      { ts: tsOf(60), user: 'UBOT', text: 'noted' },
      { ts: tsOf(120), user: 'U8', text: 'and the dashboards follow' },
    ]
    const prompts: string[] = []

    const first = new SlackWithHistory(items)
    await start(workspace, state, first, prompts)
    await waitFor(() => existsSync(cursorFile), 15_000, 'the history cursor')
    await waitFor(() => prompts.length === 1, 15_000, 'the window read by the scribe')
    for (const one of running.splice(0)) {
      await one.loop.stopAll()
      await one.sessions.disposeAll()
      await one.close()
    }

    const second = new SlackWithHistory(items)
    await start(workspace, state, second, prompts)
    await waitFor(() => second.historyCalls.length === 1, 15_000, 'the history read after the restart')

    expect(first.historyCalls[0]).toMatchObject({ channel: 'C042' })
    expect(prompts[0]).toContain('billing moves to Postgres')
    expect(prompts[0]).not.toContain('noted')
    expect(JSON.parse(readFileSync(cursorFile, 'utf8'))).toMatchObject({ channels: { 'slack:C042': tsOf(120) } })
    expect(second.historyCalls[0]?.oldest).toBe(tsOf(120))
    expect(prompts).toHaveLength(1)
  })
})
