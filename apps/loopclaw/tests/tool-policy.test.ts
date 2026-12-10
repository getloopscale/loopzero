import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { AgentOptions } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import { composeLoopClaw } from '../src/composition.js'
import { fakeBuilders } from './composition-fixtures.js'
import { FakeAgent, assistant, finished, messageEvent, waitFor } from './fakes.js'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readChatToolPolicy } from '../src/tools/tool-policy.js'
import { profileToolOptions } from '../src/tools/tool-profiles.js'
import { resolveToolSettings } from '../src/tools/tool-settings.js'

const owners = new Set(['telegram:alice', 'telegram:bob'])
const isOwner = (platform: string, sender: string) => owners.has(`${platform}:${sender}`)
const noAgents = new Map()

describe('chat tool policy', () => {
  it('gives a named owner their own profile over the agent and instance ones', () => {
    const policy = readChatToolPolicy(
      { LOOPCLAW_TOOL_PROFILE: 'full', LOOPCLAW_SENDER_TOOL_PROFILES: 'telegram:alice=minimal' },
      isOwner,
      new Map([['work', { toolProfile: 'messaging' as const }]]),
    )
    expect(policy.profileFor('telegram', 'alice', 'work')).toBe('minimal')
    expect(policy.profileFor('telegram', 'bob', 'work')).toBe('messaging')
    expect(policy.profileFor('telegram', 'bob', 'main')).toBe('full')
  })

  it('gives no tool when no profile is set anywhere', () => {
    expect(readChatToolPolicy({}, isOwner, noAgents).profileFor('telegram', 'alice', 'main')).toBeUndefined()
  })

  it('gives the coding profile when host tools are on and no profile is set', () => {
    const policy = readChatToolPolicy({ LOOPCLAW_HOST_TOOLS: 'on' }, isOwner, noAgents)

    expect(policy.profileFor('telegram', 'alice', 'main')).toBe('coding')
  })

  it('keeps a profile set with host tools on', () => {
    const policy = readChatToolPolicy({ LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_TOOL_PROFILE: 'minimal' }, isOwner, noAgents)

    expect(policy.profileFor('telegram', 'alice', 'main')).toBe('minimal')
  })

  it('refuses a sender profile for someone who is not an owner', () => {
    expect(() => readChatToolPolicy({ LOOPCLAW_SENDER_TOOL_PROFILES: 'telegram:mallory=coding' }, isOwner, noAgents)).toThrow(/mallory, who is not an owner/)
  })

  it('refuses a malformed sender entry and an unknown profile', () => {
    expect(() => readChatToolPolicy({ LOOPCLAW_SENDER_TOOL_PROFILES: 'alice=coding' }, isOwner, noAgents)).toThrow(LoopClawConfigError)
    expect(() => readChatToolPolicy({ LOOPCLAW_SENDER_TOOL_PROFILES: 'telegram:alice=root' }, isOwner, noAgents)).toThrow(LoopClawConfigError)
  })

  it('refuses a deny list naming a tool LoopClaw does not build', () => {
    expect(() => readChatToolPolicy({ LOOPCLAW_TOOL_DENY: 'shel_exec' }, isOwner, noAgents)).toThrow(/shel_exec, which is not a LoopClaw chat tool/)
  })

  it('takes the denied tools out of the profile, and ignores one the profile does not hold', () => {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'loopclaw-deny-')))
    const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX: 'danger-full-access' }, workspace, { warn: () => undefined })
    const policy = readChatToolPolicy({ LOOPCLAW_TOOL_DENY: 'list_dir,shell_exec' }, isOwner, noAgents)
    const names = profileToolOptions('minimal', settings, () => false, true, policy.deny).tools.map((tool) => tool.name)
    expect(names).toEqual(['read_file'])
  })
})

describe('chat tool policy in the composed app', () => {
  /** The tool names the chat session of `sender` opens with, under `env`. */
  async function toolsOpenedFor(sender: string, env: Record<string, string>, prepare?: (stateDir: string) => void): Promise<string[]> {
    const workspace = realpathSync(mkdtempSync(join(tmpdir(), 'loopclaw-policy-ws-')))
    const stateDir = mkdtempSync(join(tmpdir(), 'loopclaw-policy-state-'))
    prepare?.(stateDir)
    const settings = resolveToolSettings({}, workspace, { warn: () => undefined })
    const { adapters, builders } = fakeBuilders()
    const opened: AgentOptions[] = []
    const { loop } = composeLoopClaw({
      env: {
        LOOPCLAW_OWNERS: 'telegram:alice,telegram:bob',
        LOOPCLAW_DM_POLICY: 'open',
        LOOPCLAW_TELEGRAM_TOKEN: 'telegram-token-value',
        LOOPCLAW_WORKSPACE: workspace,
        LOOPCLAW_STATE_DIR: stateDir,
        LOOPCLAW_MODEL: 'm',
        OPENROUTER_API_KEY: 'k',
        ...env,
      },
      toolSettings: settings,
      agentFactory: () => {
        throw new Error('unused')
      },
      getOrCreate: async (_id, options) => {
        opened.push(options)
        return Object.assign(new FakeAgent({ frames: [assistant('ok'), finished()] }), { dispose: async () => undefined })
      },
      builders,
      write: () => undefined,
    })
    await loop.ready
    const telegram = adapters.get('telegram')!
    await telegram.deliver(messageEvent('telegram', 'hello', sender))
    await waitFor(() => telegram.sent.length === 1, 2000, 'the chat reply')
    return (opened[0]?.tools ?? []).map((tool) => tool.name)
  }

  it("opens a named owner's direct chat with their own profile, less the denied tools", async () => {
    const names = await toolsOpenedFor('alice', { LOOPCLAW_SENDER_TOOL_PROFILES: 'telegram:alice=minimal', LOOPCLAW_TOOL_DENY: 'list_dir' })
    expect(names).toContain('read_file')
    expect(names).not.toContain('list_dir')
  })

  it("opens another owner's direct chat with the main agent's profile", async () => {
    const names = await toolsOpenedFor('bob', { LOOPCLAW_SENDER_TOOL_PROFILES: 'telegram:alice=minimal', LOOPCLAW_AGENT_TOOL_PROFILES: 'main=messaging' })
    expect(names).toEqual(expect.arrayContaining(['read_file', 'list_dir', 'web_fetch']))
  })

  it('opens a direct chat with no profile anywhere without any profile tool', async () => {
    expect(await toolsOpenedFor('bob', {})).not.toContain('read_file')
  })

  /** Installs a claw `helper` that answers every Telegram message, with `manifest` merged in. */
  const installHelper = (manifest: Record<string, unknown>) => (stateDir: string) => {
    mkdirSync(join(stateDir, 'claws', 'helper', 'workspace'), { recursive: true })
    writeFileSync(join(stateDir, 'claws', 'helper', 'claw.json'), JSON.stringify({ id: 'helper', routes: ['telegram'], ...manifest }))
  }

  it("narrows a claw's direct chat to the tools its manifest allows", async () => {
    const names = await toolsOpenedFor('alice', { LOOPCLAW_AGENT_TOOL_PROFILES: 'helper=messaging' }, installHelper({ tools: ['read_file'] }))
    expect(names).toContain('read_file')
    expect(names).not.toContain('list_dir')
    expect(names).not.toContain('web_fetch')
  })

  it("gives a claw without a tools list its whole profile", async () => {
    const names = await toolsOpenedFor('alice', { LOOPCLAW_AGENT_TOOL_PROFILES: 'helper=messaging' }, installHelper({}))
    expect(names).toEqual(expect.arrayContaining(['read_file', 'list_dir', 'web_fetch']))
  })

  it('refuses to start on a claw manifest that allows a tool LoopClaw does not build', async () => {
    await expect(toolsOpenedFor('alice', {}, installHelper({ tools: ['read_flie'] }))).rejects.toThrow(/claw helper.*read_flie/)
  })
})
