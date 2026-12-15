import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { Skill } from 'loopzero-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { defineAgent } from '../../../agents/src/bridge/define-agent.js'
import { defineAppResource } from '../../src/server/agent/index.js'
import { handleMcpJsonRpc } from '../../src/server/agent/mcp-handler.js'
import { type McpSkillsDeclaration, readMcpSkills } from '../../src/server/agent/mcp-skills.js'

const agent = { default: defineAgent({ model: 'claude-sonnet-4-6', tools: [] }) }
const page = defineAppResource({ uri: 'ui://page', name: 'Page', html: '<p>hi</p>' })

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mcp-skills-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true })
})

async function onDisk(name: string, body: string): Promise<void> {
  await mkdir(join(dir, name))
  const frontmatter = `---\nname: ${name}\ndescription: From disk\n---\n`
  await writeFile(join(dir, name, 'SKILL.md'), `${frontmatter}${body}`)
}

async function connect(skills?: McpSkillsDeclaration): Promise<Client> {
  const client = new Client(
    { name: 'probe', version: '1' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://app.test/mcp'), {
      fetch: async (url, init) => {
        const request = new Request(url, init)
        const options = { request, ...(skills === undefined ? {} : { skills }) }
        return handleMcpJsonRpc(agent, 'ops', await request.clone().json(), [page], options)
      },
    }),
  )
  return client
}

const release = Skill.create({
  name: 'release',
  description: 'Ships: "carefully"',
  instructions: '# Steps',
  references: { 'checklist.md': 'Tag it' },
})

describe('an agent that publishes skills over MCP', () => {
  it('serves inline and folder skills with their files', async () => {
    await onDisk('triage', 'Sort the inbox')
    const skills = new SkillsClient(await connect({ dirs: [dir], inline: [release] }))

    const { skills: listed } = await skills.list()
    const read = Object.fromEntries(
      await Promise.all(
        listed.map(async (skill) => [
          skill.frontmatter.name,
          (await skills.read(skill)).body?.trim(),
        ]),
      ),
    )

    expect(read).toEqual({ release: '# Steps', triage: 'Sort the inbox' })
    const shipped = listed.find((skill) => skill.frontmatter.name === 'release')!
    expect(shipped.frontmatter.description).toBe('Ships: "carefully"')
    expect((await skills.read(shipped, 'references/checklist.md')).text).toBe('Tag it')
  })

  it('prefers the inline skill over a folder of the same name', async () => {
    await onDisk('release', 'Old steps')
    const skills = new SkillsClient(await connect({ dirs: [dir], inline: [release] }))

    const { skills: listed } = await skills.list()

    expect(listed.map((skill) => skill.frontmatter.description)).toEqual(['Ships: "carefully"'])
  })

  it('leaves the resources of the agent as they are for a client without the extension', async () => {
    const client = await connect({ inline: [release] })

    expect((await client.listResources()).resources.map((r) => r.uri)).toEqual(['ui://page'])
    expect((await client.readResource({ uri: 'ui://page' })).contents).toMatchObject([
      { text: '<p>hi</p>' },
    ])
    await expect(client.readResource({ uri: 'ui://gone' })).rejects.toThrow(/ui:\/\/gone/)
  })

  it('serves the skills that are valid and says which one is not', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await onDisk('triage', 'Sort the inbox')
    await mkdir(join(dir, 'broken'))
    await writeFile(join(dir, 'broken', 'SKILL.md'), 'no frontmatter')
    const skills = new SkillsClient(await connect({ dirs: [dir] }))

    expect((await skills.list()).skills).toHaveLength(1)
    expect(said).toHaveBeenCalledWith(expect.stringContaining('broken'))
  })

  it('declares nothing for an agent that publishes none', async () => {
    expect(new SkillsClient(await connect()).supported).toBe(false)
  })

  it('refuses a declaration it cannot read', () => {
    expect(() => readMcpSkills({ mcpSkills: { dirs: 'skills' } })).toThrow(/mcpSkills\.dirs/)
    expect(() => readMcpSkills({ mcpSkills: true })).toThrow(/must be an object/)
  })
})
