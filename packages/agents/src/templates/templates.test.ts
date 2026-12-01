import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { loadMcpJson } from '../bridge/mcp-file.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { loadAgentTemplate } from './load-template.js'
import {
  AGENT_TEMPLATE_RECORD,
  materializeAgentTemplate,
  readAgentTemplateRecord,
} from './materialize-template.js'
import { AgentTemplateError } from './template-errors.js'
import { agentTemplateJobs } from './template-jobs.js'
import { parseAgentManifest } from './template-manifest.js'

let base: string
let home: string

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'agent-template-'))
  // The SDK keeps the plugin trust record under the home directory, so each test gets its own.
  home = join(base, 'home')
  mkdirSync(home)
  vi.stubEnv('HOME', home)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(base, { recursive: true, force: true })
})

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

const FULL = `---
schemaVersion: 1
name: incident-triage
version: 1.2.0
description: Triage incoming incidents
agent:
  id: triage
  name: Incident Triage
  model: openrouter/anthropic/claude-sonnet-4.5
files:
  - { source: workspace/USER.md, path: USER.md }
  - { source: workspace/notes/runbook.md, path: notes/runbook.md }
skills:
  - { path: skills/runbook }
mcpServers:
  github:
    command: npx
    args: [-y, github-mcp]
    env: { GITHUB_TOKEN: "\${GITHUB_TOKEN}" }
automations:
  - id: morning
    name: Morning sweep
    schedule: { cron: "0 8 * * *", timezone: Europe/Lisbon }
    message: Sweep the incident queue
---
You triage incidents. Ask for the severity first.
`

function template(manifest = FULL): string {
  const root = join(base, 'template')
  write(root, 'AGENT.md', manifest)
  write(root, 'workspace/USER.md', 'The on-call engineer.\n')
  write(root, 'workspace/notes/runbook.md', '# Runbook\n')
  write(
    root,
    'skills/runbook/SKILL.md',
    '---\nname: runbook\ndescription: Follow the runbook\n---\nSteps.\n',
  )
  write(root, 'skills/runbook/steps.md', '1. Look.\n')
  return root
}

function withPlugin(root: string): void {
  write(
    root,
    'plugins/pager/PLUGIN.md',
    '---\nname: pager\nversion: 0.1.0\nentry: index.js\n---\nPages people.\n',
  )
  write(
    root,
    'plugins/pager/index.js',
    'export default { kind: "general", name: "pager", version: "0.1.0", register() {} }\n',
  )
}

function refusal(run: () => unknown): AgentTemplateError {
  try {
    run()
  } catch (error) {
    if (error instanceof AgentTemplateError) return error
    throw error
  }
  throw new Error('expected an AgentTemplateError')
}

describe('agent template manifest', () => {
  it('reads the frontmatter and keeps the body as instructions', () => {
    const parsed = parseAgentManifest(FULL)
    expect(parsed.manifest.name).toBe('incident-triage')
    expect(parsed.manifest.mcpServers?.github).toMatchObject({ command: 'npx' })
    expect(parsed.instructions).toBe('You triage incidents. Ask for the severity first.')
  })

  it('names the field of a misspelt key', () => {
    const error = refusal(() =>
      parseAgentManifest('---\nschemaVersion: 1\nname: x\nskils: []\n---\n'),
    )
    expect(error.file).toBe('AGENT.md')
    expect(error.message).toMatch(/skils/)
  })

  it('refuses an MCP env value that is a literal instead of a ${VAR} reference', () => {
    const error = refusal(() =>
      parseAgentManifest(
        '---\nschemaVersion: 1\nname: x\nmcpServers:\n  gh:\n    command: npx\n    env: { TOKEN: ghp_literal }\n---\n',
      ),
    )
    expect(error.field).toBe('mcpServers.gh.env.TOKEN')
    expect(error.message).toMatch(/never carries a credential/)
  })

  it('refuses another schema version, naming schemaVersion', () => {
    const error = refusal(() => parseAgentManifest('---\nschemaVersion: 2\nname: x\n---\n'))
    expect(error.field).toBe('schemaVersion')
  })

  it('refuses a manifest without frontmatter', () => {
    expect(refusal(() => parseAgentManifest('just text')).message).toMatch(/has no frontmatter/)
  })

  it('refuses YAML aliases', () => {
    expect(
      refusal(() => parseAgentManifest('---\nschemaVersion: 1\nname: &n x\ndescription: *n\n---\n'))
        .message,
    ).toMatch(/not valid YAML/)
  })
})

describe('loadAgentTemplate', () => {
  it('resolves files, skills and their sizes', () => {
    const loaded = loadAgentTemplate(template())
    expect(loaded.files.map((file) => file.path)).toEqual(['USER.md', join('notes', 'runbook.md')])
    expect(loaded.skills.map((skill) => skill.name)).toEqual(['runbook'])
    expect(loaded.totalBytes).toBeGreaterThan(0)
  })

  it('refuses a missing AGENT.md', () => {
    const root = join(base, 'empty')
    mkdirSync(root)
    expect(refusal(() => loadAgentTemplate(root)).message).toMatch(/AGENT\.md: is missing/)
  })

  it('refuses a file source that leaves the template, naming the field', () => {
    const root = template(FULL.replace('workspace/USER.md, path', '../outside.md, path'))
    const error = refusal(() => loadAgentTemplate(root))
    expect(error.field).toBe('files.0.source')
    expect(error.message).toMatch(/must stay inside the template/)
  })

  it('refuses a source that is a symbolic link', () => {
    const root = template()
    rmSync(join(root, 'workspace/USER.md'))
    symlinkSync('/etc/hostname', join(root, 'workspace/USER.md'))
    const error = refusal(() => loadAgentTemplate(root))
    expect(error.message).toMatch(/symbolic link/)
  })

  it('refuses a skill folder without SKILL.md', () => {
    const root = template()
    rmSync(join(root, 'skills/runbook/SKILL.md'))
    const error = refusal(() => loadAgentTemplate(root))
    expect(error.field).toBe('skills.0.path')
    expect(error.message).toMatch(/has no SKILL\.md/)
  })

  it('refuses a file destination the template writes itself', () => {
    const root = template(FULL.replace('path: USER.md', 'path: SOUL.md'))
    const error = refusal(() => loadAgentTemplate(root))
    expect(error.field).toBe('files.0.path')
  })

  it('refuses two files with the same destination', () => {
    const root = template(FULL.replace('path: notes/runbook.md', 'path: user.md'))
    const error = refusal(() => loadAgentTemplate(root))
    expect(error.field).toBe('files.1.path')
    expect(error.message).toMatch(/also the destination of files\.0/)
  })

  it('refuses a plugin whose PLUGIN.md names no entry, quoting the SDK', () => {
    const root = template(
      FULL.replace('mcpServers:', 'plugins:\n  - { path: plugins/pager }\nmcpServers:'),
    )
    write(root, 'plugins/pager/PLUGIN.md', '---\nname: pager\n---\n')
    const error = refusal(() => loadAgentTemplate(root))
    expect(error.file).toBe(join('plugins', 'pager', 'PLUGIN.md'))
    expect(error.field).toBe('plugins.0.path')
  })
})

describe('materializeAgentTemplate', () => {
  it('writes an ordinary workspace: persona, files, skills, MCP servers and the record', async () => {
    const loaded = loadAgentTemplate(template())
    const workspace = join(base, 'agents', 'triage')
    const made = await materializeAgentTemplate(loaded, {
      workspace,
      now: () => new Date('2026-12-01T10:00:00Z'),
    })

    expect(made.agentId).toBe('triage')
    expect(readFileSync(join(workspace, 'SOUL.md'), 'utf8')).toBe(
      'You triage incidents. Ask for the severity first.\n',
    )
    expect(readFileSync(join(workspace, 'USER.md'), 'utf8')).toBe('The on-call engineer.\n')
    expect(readFileSync(join(workspace, 'notes/runbook.md'), 'utf8')).toBe('# Runbook\n')
    expect(existsSync(join(workspace, 'skills/runbook/SKILL.md'))).toBe(true)
    expect(existsSync(join(workspace, 'skills/runbook/steps.md'))).toBe(true)
    // The framework's own `.mcp.json` loader reads what was written, with the reference resolved on the host.
    expect(loadMcpJson(workspace, { env: { GITHUB_TOKEN: 'from-host' } }).github).toMatchObject({
      command: 'npx',
      args: ['-y', 'github-mcp'],
      env: { GITHUB_TOKEN: 'from-host' },
    })
    expect(readAgentTemplateRecord(workspace)).toEqual({
      schemaVersion: 1,
      template: { name: 'incident-triage', version: '1.2.0' },
      agent: {
        id: 'triage',
        name: 'Incident Triage',
        description: 'Triage incoming incidents',
        model: 'openrouter/anthropic/claude-sonnet-4.5',
      },
      createdAt: '2026-12-01T10:00:00.000Z',
      automations: [
        {
          id: 'morning',
          name: 'Morning sweep',
          schedule: { cron: '0 8 * * *', timezone: 'Europe/Lisbon' },
          message: 'Sweep the incident queue',
        },
      ],
      plugins: [],
    })
  })

  it('takes the agent id the caller chooses over the manifest one', async () => {
    const made = await materializeAgentTemplate(loadAgentTemplate(template()), {
      workspace: join(base, 'w'),
      agentId: 'oncall',
    })
    expect(made.agentId).toBe('oncall')
    expect(readAgentTemplateRecord(made.workspace)?.agent.id).toBe('oncall')
  })

  it('refuses a workspace that already holds files, and leaves it untouched', async () => {
    const workspace = join(base, 'taken')
    write(workspace, 'mine.txt', 'keep')
    await expect(
      materializeAgentTemplate(loadAgentTemplate(template()), { workspace }),
    ).rejects.toMatchObject({ reason: 'target_not_empty' })
    expect(readFileSync(join(workspace, 'mine.txt'), 'utf8')).toBe('keep')
    expect(existsSync(join(workspace, 'SOUL.md'))).toBe(false)
  })

  it('accepts an empty existing workspace directory', async () => {
    const workspace = join(base, 'empty-ws')
    mkdirSync(workspace)
    const made = await materializeAgentTemplate(loadAgentTemplate(template()), { workspace })
    expect(existsSync(join(made.workspace, AGENT_TEMPLATE_RECORD))).toBe(true)
  })

  it('refuses bundled plugins without consent and writes nothing', async () => {
    const root = template(
      FULL.replace('mcpServers:', 'plugins:\n  - { path: plugins/pager }\nmcpServers:'),
    )
    withPlugin(root)
    const workspace = join(base, 'consent')
    await expect(
      materializeAgentTemplate(loadAgentTemplate(root), { workspace }),
    ).rejects.toMatchObject({
      reason: 'consent_required',
      message: expect.stringContaining('pager'),
    })
    expect(existsSync(workspace)).toBe(false)
  })

  it('installs and trusts bundled plugins once they are accepted', async () => {
    const root = template(
      FULL.replace('mcpServers:', 'plugins:\n  - { path: plugins/pager }\nmcpServers:'),
    )
    withPlugin(root)
    const made = await materializeAgentTemplate(loadAgentTemplate(root), {
      workspace: join(base, 'plugged'),
      acceptPlugins: true,
    })
    expect(made.plugins).toEqual(['pager'])
    expect(readAgentTemplateRecord(made.workspace)?.plugins).toEqual(['pager'])
    expect(existsSync(join(made.workspace, '.loopzero/plugins/pager/index.js'))).toBe(true)
    const trust = readFileSync(
      join(home, '.loopzero/plugins/trusted-workspace-plugins.json'),
      'utf8',
    )
    expect(trust).toContain(join(made.workspace, '.loopzero/plugins/pager'))
  })

  it('a workspace without a record reads as not made from a template', () => {
    expect(readAgentTemplateRecord(base)).toBeUndefined()
  })
})

describe('agentTemplateJobs', () => {
  const target = { platform: 'inbox', channelId: 'triage' }
  const withPager = (): string =>
    template(FULL.replace('mcpServers:', 'plugins:\n  - { path: plugins/pager }\nmcpServers:'))

  async function made(root: string, acceptPlugins = false): Promise<string> {
    const result = await materializeAgentTemplate(loadAgentTemplate(root), {
      workspace: join(base, 'runtime'),
      acceptPlugins,
      now: () => new Date('2026-12-01T10:00:00.000Z'),
    })
    return result.workspace
  }

  it('turns each automation into a job that runs as the agent, with the servers resolved', async () => {
    const root = withPager()
    withPlugin(root)
    const workspace = await made(root, true)
    const runtime = await agentTemplateJobs(workspace, {
      agentId: 'triage',
      target,
      env: { GITHUB_TOKEN: 'from-host' },
    })
    expect(runtime?.missing).toEqual([])
    expect(runtime?.plugins).toEqual(['pager'])
    expect(runtime?.mcpServers.github).toMatchObject({
      command: 'npx',
      env: { GITHUB_TOKEN: 'from-host' },
    })
    expect(runtime?.jobs).toEqual([
      {
        automation: expect.objectContaining({ id: 'morning' }),
        job: {
          id: 'agent-triage-morning',
          name: 'Morning sweep',
          cron: '0 8 * * *',
          timezone: 'Europe/Lisbon',
          prompt: 'Sweep the incident queue',
          target,
          agent: 'triage',
          createdAt: Date.parse('2026-12-01T10:00:00.000Z'),
        },
      },
    ])
  })

  it('disables every automation, naming the variable, when an MCP reference is not set', async () => {
    const runtime = await agentTemplateJobs(await made(template()), {
      agentId: 'triage',
      target,
      env: {},
    })
    expect(runtime?.jobs[0]?.disabled).toMatch(/a requirement is not met: .*GITHUB_TOKEN.*not set/)
  })

  it('disables the automations when an accepted plugin left the workspace', async () => {
    const root = withPager()
    withPlugin(root)
    const workspace = await made(root, true)
    rmSync(join(workspace, '.loopzero/plugins/pager'), { recursive: true })
    const runtime = await agentTemplateJobs(workspace, {
      agentId: 'triage',
      target,
      env: { GITHUB_TOKEN: 't' },
    })
    expect(runtime?.plugins).toEqual([])
    expect(runtime?.jobs[0]?.disabled).toContain(
      'plugin pager was accepted with the template and is no longer in the workspace',
    )
  })

  it('keeps an automation the template declares disabled off', async () => {
    const root = template(
      FULL.replace(
        'message: Sweep the incident queue',
        'message: Sweep the incident queue\n    enabled: false',
      ),
    )
    const runtime = await agentTemplateJobs(await made(root), {
      agentId: 'triage',
      target,
      env: { GITHUB_TOKEN: 't' },
    })
    expect(runtime?.jobs[0]?.disabled).toBe('the template declares it disabled')
  })

  it('reads a workspace not made from a template as undefined', async () => {
    expect(await agentTemplateJobs(base, { agentId: 'x', target, env: {} })).toBeUndefined()
  })
})
