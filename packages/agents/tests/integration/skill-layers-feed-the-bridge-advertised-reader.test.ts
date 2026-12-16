/**
 * The bridge consumes `createSkillLayers` as a `skills` resolver: the layers' settings reach a real SDK
 * agent, and `skillsRead: 'advertised'` serves what that agent lists, legacy binary gate included,
 * through the same disclosure rule the layers' own `skill_read` applies.
 */
import 'reflect-metadata'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import type * as SdkModule from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ lastOpts: undefined as undefined | { tools?: unknown[] } }))

vi.mock('loopzero-sdk', async (importOriginal) => {
  const real = await importOriginal<typeof SdkModule>()
  return {
    ...real,
    Agent: {
      // A real SDK agent, so its skills manager is the SDK's own resolution of the layers' settings.
      getOrCreate: async (_id: string, opts: { tools?: unknown[] }) => {
        h.lastOpts = opts
        return real.Agent.create({ ...opts, tools: [] } as never)
      },
    },
  }
})

const { AgentBuilder } = await import('../../src/bridge/agent-builder.js')
const { toAgentFactory } = await import('../../src/bridge/agent-factory.js')
const { createLegacySkillBinaries, createSkillLayers } = await import('../../src/skills-entry.js')

function skillRoot(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'layers-bridge-'))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name))
    writeFileSync(join(dir, name, 'SKILL.md'), text)
  }
  return dir
}

async function readThroughBridge(roots: string[], name: string): Promise<string> {
  const layers = createSkillLayers({
    roots,
    legacy: createLegacySkillBinaries({ onWarning: () => {} }),
  })
  const def = AgentBuilder.create()
    .model('m')
    .skills((() => layers.resolve()) as never, { read: 'advertised' })
    .build()
  await toAgentFactory(def as never, {
    apiKey: 'k',
    approvals: { kind: 'auto-reject', reason: 'test' },
  })('s1')
  const tool = (h.lastOpts?.tools ?? []).find(
    (t) => (t as { name?: string }).name === 'skill_read',
  ) as {
    handler: (input: unknown) => unknown
  }
  return String(await tool.handler({ name }))
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('skill layers through the bridge advertised reader', () => {
  it('serves a folder skill the layers resolved', async () => {
    const root = skillRoot({
      plain: '---\nname: plain\ndescription: plain skill\n---\nPLAIN-BODY\n',
    })
    expect(await readThroughBridge([root], 'plain')).toContain('PLAIN-BODY')
  })

  it('keeps a legacy requires: skill unreadable until its binary is on PATH', async () => {
    const old =
      '---\nname: old\ndescription: old skill\nrequires: layers-bridge-bin\n---\nOLD-BODY\n'
    const root = skillRoot({ old })
    expect(await readThroughBridge([root], 'old')).not.toContain('OLD-BODY')
    const bin = mkdtempSync(join(tmpdir(), 'layers-bridge-bin-'))
    writeFileSync(join(bin, 'layers-bridge-bin'), '#!/bin/sh\n')
    chmodSync(join(bin, 'layers-bridge-bin'), 0o755)
    vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH ?? ''}`)
    expect(await readThroughBridge([root], 'old')).toContain('OLD-BODY')
  })
})
