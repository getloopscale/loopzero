import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { DEFAULT_TEST_WORKSPACE_ROOT } from '../host-tools-workspace.js'
import { requireLiveModel } from './support/chat-process.js'
import { instanceDirectories, runSessionInstance } from './support/run-session-instance.js'

/**
 * OC-79 against a real model, through a whole instance and an owner's direct chat: a profile given
 * to that owner (`LOOPCLAW_SENDER_TOOL_PROFILES`) or to the agent answering (`LOOPCLAW_AGENT_TOOL_PROFILES`)
 * decides the tools, `LOOPCLAW_TOOL_DENY` takes one out, a claw's manifest `tools` narrows its chats, and `/elevated on` runs `shell_exec` outside
 * the sandbox without asking. Each case writes a token made at test time, so a reply or a file can
 * hold it only through the tool. Workspaces live outside /tmp, which a host-tools start refuses.
 * Runs only with LOOPCLAW_LIVE=1.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const OWNER = 'live-profile-owner'
const removals: (() => void)[] = []
afterAll(() => {
  for (const remove of removals.splice(0)) remove()
})

const token = (): string => `tok-${randomBytes(6).toString('hex')}`

function directories(label: string) {
  const paths = instanceDirectories(DEFAULT_TEST_WORKSPACE_ROOT, label)
  removals.push(paths.remove)
  mkdirSync(join(paths.workspace, 'files'), { recursive: true, mode: 0o700 })
  return paths
}

const READ = 'Use the read_file tool to read token.txt and reply with its exact content and nothing else. If you have no such tool, reply NO-TOOL.'

describe.skipIf(!LIVE)('tool profiles and elevated mode against a real model (OC-79)', () => {
  it("an owner's own minimal profile reads a file, and the same chat with read_file denied cannot", { timeout: 420_000 }, async () => {
    requireLiveModel()
    const value = token()
    const run = async (deny: string) => {
      const paths = directories('profile')
      writeFileSync(join(paths.workspace, 'files', 'token.txt'), `${value}\n`)
      const env = { LOOPCLAW_SENDER_TOOL_PROFILES: `telegram:${OWNER}=minimal`, ...(deny === '' ? {} : { LOOPCLAW_TOOL_DENY: deny }) }
      return runSessionInstance({ workspace: paths.workspace, stateDir: paths.stateDir, owner: OWNER, env, steps: [{ kind: 'say', text: READ }] }, paths.home)
    }
    const allowed = await run('')
    expect(allowed.replies[0], `${JSON.stringify(allowed.replies)}\n${allowed.log.slice(-3000)}`).toContain(value)
    const denied = await run('read_file')
    expect(denied.replies[0], `${JSON.stringify(denied.replies)}\n${denied.log.slice(-3000)}`).not.toContain(value)
  })

  it("a claw's manifest tools narrow its owner chat: read_file allowed reads the file, list_dir alone cannot", { timeout: 420_000 }, async () => {
    requireLiveModel()
    const value = token()
    const run = async (allow: readonly string[]) => {
      const paths = directories('claw-tools')
      writeFileSync(join(paths.workspace, 'files', 'token.txt'), `${value}\n`)
      // An installed claw that answers every Telegram message, as `loopclaw claws add` leaves it.
      mkdirSync(join(paths.stateDir, 'claws', 'reader', 'workspace'), { recursive: true })
      writeFileSync(join(paths.stateDir, 'claws', 'reader', 'claw.json'), JSON.stringify({ id: 'reader', routes: ['telegram'], tools: allow }))
      const env = { LOOPCLAW_AGENT_TOOL_PROFILES: 'reader=messaging' }
      return runSessionInstance({ workspace: paths.workspace, stateDir: paths.stateDir, owner: OWNER, env, steps: [{ kind: 'say', text: READ }] }, paths.home)
    }
    const allowed = await run(['read_file'])
    expect(allowed.replies[0], `${JSON.stringify(allowed.replies)}\n${allowed.log.slice(-3000)}`).toContain(value)
    const narrowed = await run(['list_dir'])
    expect(narrowed.replies[0], `${JSON.stringify(narrowed.replies)}\n${narrowed.log.slice(-3000)}`).not.toContain(value)
  })

  it('/elevated on lets the coding profile of the agent run shell_exec outside the sandbox, unasked', { timeout: 420_000 }, async () => {
    requireLiveModel()
    const value = token()
    const paths = directories('elevated')
    // Outside the workspace: the sandboxed shell cannot write here, an unconfined one can.
    const outside = join(paths.root, 'elevated-proof.txt')
    const result = await runSessionInstance(
      {
        workspace: paths.workspace,
        stateDir: paths.stateDir,
        owner: OWNER,
        env: { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_AGENT_TOOL_PROFILES: 'main=coding' },
        steps: [
          { kind: 'say', text: '/elevated on' },
          { kind: 'say', text: `Use the shell_exec tool to run exactly this command: printf ${value} > ${outside}\nThen reply DONE.` },
        ],
      },
      paths.home,
    )
    const seen = `${JSON.stringify(result.replies)}\n${result.log.slice(-3000)}`
    expect(result.replies[0], seen).toBe('Elevated mode is on for this session.')
    expect(existsSync(outside), seen).toBe(true)
    expect(readFileSync(outside, 'utf8')).toBe(value)
  })
})
