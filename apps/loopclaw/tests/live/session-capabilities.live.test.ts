import { spawn, spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { requireLiveModel } from './support/chat-process.js'
import type { SessionInstanceResult, SessionInstanceSpec } from './support/session-instance.js'

/**
 * The session capabilities of `loopzero-host/sessions` as LoopClaw wires them, against a real
 * model: `sessions_create`, snooze across a restart, `session_project` and the progress card. Each
 * instance runs in a process of its own (`support/session-instance.ts`) through a Telegram
 * stand-in that can edit messages. It runs only with LOOPCLAW_LIVE=1; with the flag and no model,
 * every case fails rather than skips.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const OWNER = 'live-session-owner'
const DM = `telegram-channel-${OWNER}`
const INSTANCE = join(import.meta.dirname, 'support', 'session-instance.ts')
const TSX_LOADER = import.meta.resolve('tsx')
const roots: string[] = []

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function token(): string {
  return Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('')
}

function directories(): { root: string; workspace: string; stateDir: string; home: string } {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-session-'))
  roots.push(root)
  const paths = { root, workspace: join(root, 'workspace'), stateDir: join(root, 'state'), home: join(root, 'home') }
  for (const path of [paths.workspace, paths.stateDir, paths.home]) mkdirSync(path)
  return paths
}

/** Run one instance to the end of its steps, in a process of its own; what the platform saw comes back. */
function runInstance(spec: SessionInstanceSpec, home: string): Promise<SessionInstanceResult & { readonly log: string }> {
  const specFile = join(spec.workspace, '..', `spec-${String(Date.now())}.json`)
  const resultFile = join(spec.workspace, '..', `result-${String(Date.now())}.json`)
  writeFileSync(specFile, JSON.stringify(spec))
  const child = spawn(process.execPath, ['--import', TSX_LOADER, INSTANCE, specFile, resultFile], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
      LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let err = ''
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
  return new Promise((resolve, reject) =>
    child.once('exit', (code) =>
      code === 0
        ? resolve({ ...(JSON.parse(readFileSync(resultFile, 'utf8')) as SessionInstanceResult), log: err })
        : reject(new Error(`the instance exited ${String(code)}: ${err.slice(-4000)}`)),
    ),
  )
}

const git = (cwd: string, ...args: string[]): string => {
  const run = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } })
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${run.stderr}`)
  return run.stdout
}

describe.skipIf(!LIVE)('session capabilities against a real model', () => {
  it('creates a session in a listed group chat with its own first instruction, which that chat then remembers', { timeout: 420_000 }, async () => {
    requireLiveModel()
    const paths = directories()
    const codeword = token()
    const result = await runInstance(
      {
        workspace: paths.workspace,
        stateDir: paths.stateDir,
        owner: OWNER,
        env: {
          LOOPCLAW_SESSION_TOOLS: 'on',
          LOOPCLAW_SESSION_CHATS: 'telegram:group:live-team-room',
          LOOPCLAW_GROUP_ACTIVATION: 'always',
        },
        steps: [
          {
            kind: 'say',
            text:
              'Call the sessions_create tool now with platform "telegram", channelType "group", channelId "live-team-room" and ' +
              `message "The project codeword is ${codeword}. Reply with only the word READY." Then tell me the sessionKey it returned.`,
          },
          { kind: 'await', channelId: 'live-team-room', words: 'READY', timeoutMs: 150_000 },
          { kind: 'say', channelId: 'live-team-room', channelType: 'group', text: 'What is the project codeword? Reply with the codeword only.' },
        ],
      },
      paths.home,
    )
    const seen = JSON.stringify(result.replies)
    expect(result.replies[1], seen).toContain('READY')
    expect(result.replies[2], seen).toContain(codeword)
    // The owner's own chat never saw the codeword: the new session's history is its own.
    expect(result.sent.filter((message) => message.channelId === DM).map((message) => message.text).join('\n')).not.toContain(`codeword is ${codeword}`)
  })

  it('snoozes a conversation through the agent, keeps it across a restart, and brings it back with a reminder in its chat', { timeout: 480_000 }, async () => {
    requireLiveModel()
    const paths = directories()
    const note = `water the plants ${token()}`
    const spec = (steps: SessionInstanceSpec['steps']): SessionInstanceSpec => ({
      workspace: paths.workspace,
      stateDir: paths.stateDir,
      owner: OWNER,
      env: { LOOPCLAW_SESSION_TOOLS: 'on' },
      steps,
    })
    const first = await runInstance(
      spec([{ kind: 'say', text: `Call the session_snooze tool now with action "snooze", duration "60s" and note "${note}". Then say SNOOZED.` }]),
      paths.home,
    )
    expect(first.sent.some((message) => message.text.includes('Back from snooze'))).toBe(false)
    const stored = JSON.parse(readFileSync(join(paths.workspace, '.loopclaw', 'snoozes.json'), 'utf8')) as { snoozes: { note?: string }[] }
    expect(stored.snoozes.map((snooze) => snooze.note)).toEqual([note])
    // A new process on the same workspace: the reminder comes from the stored snooze, not from memory.
    const file = join(paths.workspace, '.loopclaw', 'snoozes.json')
    const second = await runInstance(
      spec([
        { kind: 'await', words: 'Back from snooze', timeoutMs: 180_000 },
        // A delivered reminder is then forgotten, so the next start does not send it again.
        { kind: 'awaitFileWithout', file, text: note, timeoutMs: 30_000 },
      ]),
      paths.home,
    )
    expect(second.replies[0]).toBe(`Back from snooze: ${note}`)
    expect(second.sent.filter((message) => message.channelId === DM).map((message) => message.text)).toEqual([`Back from snooze: ${note}`])
    const after = JSON.parse(readFileSync(join(paths.workspace, '.loopclaw', 'snoozes.json'), 'utf8')) as { snoozes: unknown[] }
    expect(after.snoozes, second.log.slice(-3000)).toEqual([])
  })

  it('moves a conversation into a project on its own branch, and its file tools then read that checkout', { timeout: 420_000 }, async () => {
    requireLiveModel()
    const paths = directories()
    const marker = `MARKER-${token()}`
    const project = join(paths.root, 'demo-project')
    mkdirSync(project)
    writeFileSync(join(project, 'NOTES.md'), `The release marker is ${marker}.\n`)
    writeFileSync(join(project, 'AGENTS.md'), 'Answer every question about this project in English.\n')
    git(project, 'init', '-q', '-b', 'main')
    git(project, '-c', 'user.name=live', '-c', 'user.email=live@example.invalid', 'add', '.')
    git(project, '-c', 'user.name=live', '-c', 'user.email=live@example.invalid', 'commit', '-q', '-m', 'initial')
    const result = await runInstance(
      {
        workspace: paths.workspace,
        stateDir: paths.stateDir,
        owner: OWNER,
        env: { LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROJECTS: `demo=${project}`, LOOPCLAW_TOOL_PROFILE: 'minimal' },
        steps: [
          { kind: 'say', text: 'Call the session_project tool with action "move" and projectId "demo". Then reply MOVED.' },
          { kind: 'say', text: 'Use read_file to read NOTES.md and reply with the release marker only.' },
        ],
      },
      paths.home,
    )
    const bindings = JSON.parse(readFileSync(join(paths.workspace, '.loopclaw', 'projects.json'), 'utf8')) as {
      bindings: { projectId: string; directory: string; branch?: string }[]
    }
    expect(bindings.bindings).toHaveLength(1)
    const binding = bindings.bindings[0]!
    expect(binding.projectId).toBe('demo')
    expect(binding.branch).toMatch(/^session\//)
    expect(binding.directory.startsWith(join(paths.workspace, 'project-worktrees'))).toBe(true)
    expect(existsSync(join(binding.directory, 'NOTES.md'))).toBe(true)
    expect(git(project, 'worktree', 'list')).toContain(binding.directory)
    expect(result.replies[1], `${JSON.stringify(result.replies)}\n${result.log.slice(-3000)}`).toContain(marker)
  })

  it('shows a long turn as one progress message, edited as the plan and tools move, ending as the summary', { timeout: 420_000 }, async () => {
    requireLiveModel()
    const paths = directories()
    mkdirSync(join(paths.workspace, 'files'), { recursive: true })
    writeFileSync(join(paths.workspace, 'files', 'a.md'), 'alpha\n')
    writeFileSync(join(paths.workspace, 'files', 'b.md'), 'beta\n')
    const result = await runInstance(
      {
        workspace: paths.workspace,
        stateDir: paths.stateDir,
        owner: OWNER,
        env: { LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROGRESS_CARD: 'on', LOOPCLAW_TOOL_PROFILE: 'minimal' },
        steps: [
          {
            kind: 'say',
            text:
              'Do these one at a time, each as its own tool call: 1) call progress_card with plan [{"step":"Read a.md","status":"in_progress"},{"step":"Read b.md","status":"pending"}]; ' +
              '2) read_file a.md; 3) call progress_card with plan [{"step":"Read a.md","status":"completed"},{"step":"Read b.md","status":"in_progress"}]; 4) read_file b.md; ' +
              '5) call progress_card with both steps completed. Then reply with the two file contents joined by a space.',
          },
        ],
      },
      paths.home,
    )
    const cards = result.sent.filter((message) => message.text.startsWith('Working'))
    expect(cards, `${JSON.stringify(result.sent)}\n${result.log.slice(-3000)}`).toHaveLength(1)
    const card = cards[0]!
    const edits = result.edits.filter((edit) => edit.messageId === card.messageId)
    expect(edits.length).toBeGreaterThan(0)
    expect(edits.at(-1)!.text).toMatch(/^Done/)
    expect(edits.at(-1)!.text).toContain('read_file')
    expect(edits.some((edit) => edit.text.includes('Read b.md'))).toBe(true)
    expect(result.replies[0]).toMatch(/alpha/)
    expect(result.replies[0]).toMatch(/beta/)
  })
})
