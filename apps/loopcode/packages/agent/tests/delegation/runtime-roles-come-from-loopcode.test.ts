/**
 * Every role the runtime can delegate to went through this product's own discovery.
 *
 * Since `loopzero-sdk` 0.16.0 a local agent whose `settingSources` names `"user"` reads
 * `agents/*.md` from the SDK's user root (`LOOPZERO_HOME` when set, `~/.loopzero` otherwise) by
 * itself. This product passes `"user"` (the user `mcp.json` arrives only through it) and also hands
 * the SDK its own role set inline, built by `discoverRoles` with the subagent memory folded into each
 * prompt. An inline role shadows a disk role of the same name, so the two readers agree while they
 * read the same directory.
 *
 * They stopped agreeing when `LOOPZERO_HOME` points outside the operator's home. Measured on SDK
 * 0.17.0 before the fix: a role in `$LOOPZERO_HOME/agents/` was absent from the inline set and
 * present in `Agent.describe`, loaded by the SDK from disk with its `memory: user` declaration and
 * without the notes it declares. On SDK 0.15.0 the same role was absent from both.
 *
 * The assertions go through the real runtime path (`toAgentFactory`), because the property is about
 * what the SDK agent ends up holding, not about what `discoverRoles` returns.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { TRUSTED } from '../helpers/advertised-skill-read.js'
import { tempRoot } from '../helpers/temp-root.js'

const saved = { HOME: process.env.HOME, LOOPZERO_HOME: process.env.LOOPZERO_HOME }

function restore(name: keyof typeof saved): void {
  const value = saved[name]
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

let home: string
let stateDir: string

beforeEach(() => {
  home = tempRoot('runtime-roles-home-')
  stateDir = tempRoot('runtime-roles-state-')
  process.env.HOME = home
  process.env.LOOPZERO_HOME = stateDir
})

afterEach(() => {
  restore('HOME')
  restore('LOOPZERO_HOME')
})

function writeRole(agentsDir: string, name: string, memory?: string): void {
  mkdirSync(agentsDir, { recursive: true })
  const scope = memory === undefined ? '' : `memory: ${memory}\n`
  writeFileSync(
    join(agentsDir, `${name}.md`),
    `---\nname: ${name}\ndescription: ${name} role\n${scope}---\n\nbody of ${name}\n`,
  )
}

function writeUserMemory(name: string, note: string): void {
  mkdirSync(join(home, '.claude', 'agent-memory', name), { recursive: true })
  writeFileSync(join(home, '.claude', 'agent-memory', name, 'MEMORY.md'), note)
}

interface RuntimeAgent {
  readonly agentId: string
  readonly options: { readonly agents?: Record<string, { readonly prompt: string }> }
  close?: () => Promise<void>
}

async function buildRuntimeAgent(cwd: string): Promise<RuntimeAgent> {
  const { buildChatAgent } = await import('../../src/chat/chat.js')
  const { toAgentFactory } = await import('loopzero-agents')
  const def = await buildChatAgent({
    surface: 'headless',
    cwd,
    home,
    posture: TRUSTED,
    config: {
      sandbox_mode: 'read-only',
      approval_policy: 'on-request',
      model: 'gpt-5.4',
      reasoning_effort: 'medium',
      hooks: [],
      skills: [],
      memory: false,
      declaredWindow: undefined,
      contextWindow: { window: 1000 },
      sandboxPosture: { enforced: true, detail: 'test', mode: 'read-only' },
    },
  } as never)
  return (await toAgentFactory(def as never, {
    apiKey: 'sk-test-runtime-roles-0000',
    approvals: {
      kind: 'auto-approve',
      confinedBy: { mode: 'workspace-write', enforced: true, detail: 'test double' },
      reason: 'test surface',
    },
    overrides: { cwd } as never,
  })(`s-${Math.random()}`)) as unknown as RuntimeAgent
}

async function describedSubagents(agent: RuntimeAgent): Promise<string[]> {
  const { Agent } = await import('loopzero-sdk')
  const described = await Agent.describe(agent.agentId)
  return described.subagents.map((s) => s.name).sort()
}

describe('the runtime holds only roles this product discovered', () => {
  // getloopscale/loopzero#159: LoopCode refuses a role whose memory scope it cannot honor. Before
  // `local.subagentSources: []` the runtime read the same file from disk and the refused role was
  // delegable anyway, without its notes.
  it('test_a_role_this_product_refuses_is_not_delegable', async () => {
    // Under the SDK's own user root, so the runtime reads the file whether or not LoopCode keeps it.
    writeRole(join(stateDir, 'agents'), 'note-taker', 'team')
    writeRole(join(stateDir, 'agents'), 'reviewer')

    const agent = await buildRuntimeAgent(tempRoot('runtime-roles-cwd-'))
    try {
      expect(Object.keys(agent.options.agents ?? {}).sort()).toEqual(['reviewer'])
      expect(await describedSubagents(agent)).toEqual(['reviewer'])
    } finally {
      await agent.close?.()
    }
  })

  it('test_a_role_under_loopzero_home_reaches_the_runtime_with_its_memory', async () => {
    writeRole(join(stateDir, 'agents'), 'state-role', 'user')
    writeUserMemory('state-role', 'NOTE-FROM-STATE-ROLE-MEMORY')

    const agent = await buildRuntimeAgent(tempRoot('runtime-roles-cwd-'))
    try {
      expect(
        agent.options.agents?.['state-role']?.prompt,
        'the role skipped this product',
      ).toContain('NOTE-FROM-STATE-ROLE-MEMORY')
    } finally {
      await agent.close?.()
    }
  })

  it('test_every_role_the_runtime_describes_is_in_the_inline_set', async () => {
    writeRole(join(home, '.loopzero', 'agents'), 'home-role')
    writeRole(join(stateDir, 'agents'), 'state-role')

    const agent = await buildRuntimeAgent(tempRoot('runtime-roles-cwd-'))
    try {
      const inline = Object.keys(agent.options.agents ?? {}).sort()
      expect(await describedSubagents(agent)).toEqual(['home-role', 'state-role'])
      expect(inline).toEqual(['home-role', 'state-role'])
    } finally {
      await agent.close?.()
    }
  })

  it('test_a_project_role_still_wins_over_a_loopzero_home_role_of_the_same_name', async () => {
    const cwd = tempRoot('runtime-roles-cwd-')
    writeRole(join(cwd, '.loopzero', 'agents'), 'shared')
    writeRole(join(stateDir, 'agents'), 'shared')
    writeFileSync(
      join(cwd, '.loopzero', 'agents', 'shared.md'),
      '---\nname: shared\ndescription: from the project\n---\n\nPROJECT-BODY\n',
    )

    const agent = await buildRuntimeAgent(cwd)
    try {
      expect(agent.options.agents?.['shared']?.prompt).toContain('PROJECT-BODY')
    } finally {
      await agent.close?.()
    }
  })
})
