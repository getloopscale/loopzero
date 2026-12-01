import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  createSessionLauncher,
  openProgressCards,
  openSessionProjects,
  openSessionSnoozes,
  progressCardTool,
  sessionProjectTool,
  sessionsCreateTool,
  sessionSnoozeTool,
  type SessionChat,
  type ToolSessionResolver,
} from '../../src/sessions/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'host-session-tools-'))
  dirs.push(dir)
  return dir
}

const chat: SessionChat = { platform: 'telegram', channelId: '42', channelType: 'dm' }
/** Thread ids are `agent-<key>`; a run whose thread names no known session resolves to none. */
const resolve: ToolSessionResolver = ({ threadId, sessionKey }) => {
  const key = sessionKey ?? threadId?.replace(/^agent-/, '')
  return key === 's1' || key === 's2' ? { sessionKey: key, chat } : undefined
}
const call = async (
  tool: { handler: (input: Record<string, unknown>, ctx?: { threadId?: string }) => unknown },
  input: Record<string, unknown>,
  threadId?: string,
) =>
  JSON.parse(
    String(await tool.handler(input, threadId === undefined ? {} : { threadId })),
  ) as Record<string, unknown>

describe('session_snooze', () => {
  const tool = () => {
    const snoozes = openSessionSnoozes({
      file: join(tempDir(), 'snoozes.json'),
      deliver: async () => ({ ok: true }),
      clock: () => 0,
    })
    return { snoozes, tool: sessionSnoozeTool({ snoozes, resolve, clock: () => 0 }) }
  }

  it("snoozes the calling run's own session for a duration", async () => {
    const { snoozes, tool: snooze } = tool()
    expect(
      await call(snooze, { action: 'snooze', duration: '2h', note: 'deploy' }, 'agent-s1'),
    ).toEqual({
      ok: true,
      sessionKey: 's1',
      until: '1970-01-01T02:00:00.000Z',
      chat: 'telegram:dm:42',
    })
    expect(snoozes.get('s1')).toMatchObject({ until: 7_200_000, note: 'deploy', chat })
    expect(await call(snooze, { action: 'status' }, 'agent-s1')).toMatchObject({
      snoozed: true,
      note: 'deploy',
    })
    expect(await call(snooze, { action: 'wake' }, 'agent-s1')).toEqual({
      ok: true,
      sessionKey: 's1',
      woken: true,
    })
  })

  it('answers a run in no session with unknown_session, and a bad time with invalid_input', async () => {
    const { tool: snooze } = tool()
    expect(await call(snooze, { action: 'snooze', duration: '1h' }, 'control-agent')).toMatchObject(
      { ok: false, code: 'unknown_session' },
    )
    expect(
      await call(snooze, { action: 'snooze', duration: '1h', sessionKey: 's2' }, 'control-agent'),
    ).toMatchObject({ ok: true, sessionKey: 's2' })
    expect(await call(snooze, { action: 'snooze', until: 'tomorrow' }, 'agent-s1')).toMatchObject({
      ok: false,
      code: 'invalid_input',
    })
  })
})

describe('session_project', () => {
  it('lists the projects, moves the session once, and reads where it works', async () => {
    const root = tempDir()
    const directory = join(root, 'notes')
    mkdirSync(directory)
    const projects = openSessionProjects({
      projects: [{ id: 'notes', name: 'Notes', directory }],
      file: join(root, 'projects.json'),
      worktreesDir: join(root, 'worktrees'),
    })
    const moved: string[] = []
    const tool = sessionProjectTool({
      projects,
      resolve,
      onMoved: (binding) => {
        moved.push(binding.sessionKey)
      },
    })
    expect(await call(tool, { action: 'list' })).toEqual({
      ok: true,
      projects: [{ id: 'notes', name: 'Notes' }],
    })
    expect(await call(tool, { action: 'move', projectId: 'notes' }, 'agent-s1')).toMatchObject({
      ok: true,
      projectId: 'notes',
      directory,
    })
    expect(moved).toEqual(['s1'])
    expect(await call(tool, { action: 'status' }, 'agent-s1')).toEqual({
      ok: true,
      sessionKey: 's1',
      project: { sessionKey: 's1', projectId: 'notes', directory },
    })
    expect(await call(tool, { action: 'move', projectId: 'notes' }, 'agent-s1')).toMatchObject({
      ok: false,
      code: 'already_bound',
    })
  })
})

describe('progress_card', () => {
  it("writes the calling session's card and clears it", async () => {
    const cards = openProgressCards({ file: join(tempDir(), 'cards.json') })
    const tool = progressCardTool({ cards, resolve })
    expect(
      await call(
        tool,
        {
          plan: [
            { step: 'a', status: 'completed' },
            { step: 'b', status: 'in_progress' },
          ],
          markdown: 'n',
        },
        'agent-s1',
      ),
    ).toEqual({ ok: true, steps: 2, completed: 1 })
    expect(cards.read('s1')?.plan).toHaveLength(2)
    expect(await call(tool, {}, 'agent-s1')).toEqual({
      ok: true,
      cleared: true,
      message: 'Progress card cleared.',
    })
    expect(await call(tool, { plan: [{ step: 'a', status: 'x' }] }, 'agent-s1')).toMatchObject({
      ok: false,
      code: 'invalid_progress_card',
    })
  })
})

describe('sessions_create', () => {
  it("creates the session in a named chat, or in the calling run's own chat", async () => {
    const group: SessionChat = { platform: 'telegram', channelId: '-100', channelType: 'group' }
    const launcher = createSessionLauncher({
      allowedChats: (origin) => [...(origin === undefined ? [] : [origin]), group],
      open: async (target) => ({
        sessionKey: `k${target.channelId}`,
        sessionId: `a${target.channelId}`,
      }),
      start: async () => undefined,
    })
    const tool = sessionsCreateTool({
      launcher,
      originOf: (threadId) => (threadId === 'agent-s1' ? chat : undefined),
    })
    expect(
      await call(
        tool,
        { message: 'go', platform: 'telegram', channelType: 'group', channelId: '-100' },
        'agent-s1',
      ),
    ).toEqual({
      ok: true,
      sessionKey: 'k-100',
      sessionId: 'a-100',
      chat: 'telegram:group:-100',
      runStarted: true,
    })
    expect(await call(tool, {}, 'agent-s1')).toMatchObject({
      ok: true,
      chat: 'telegram:dm:42',
      runStarted: false,
    })
    expect(await call(tool, { message: 'go' })).toMatchObject({
      ok: false,
      code: 'target_required',
    })
    expect(await call(tool, { platform: 'telegram' }, 'agent-s1')).toMatchObject({
      ok: false,
      code: 'invalid_input',
    })
  })
})
