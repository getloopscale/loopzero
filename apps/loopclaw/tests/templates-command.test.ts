/** OC-130: `loopclaw templates` creates an agent workspace from an AGENT.md template, usable by LOOPCLAW_AGENTS. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { templatesCommand } from '../src/agent/templates-command.js'
import { readPersonaPrompt } from '../src/control-plane/agent-factory.js'
import { readAgentRouter } from '../src/routing/routing-env.js'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'templates-command-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function write(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

function template(extra = ''): void {
  write(
    'tpl/AGENT.md',
    `---\nschemaVersion: 1\nname: pirate-helper\nversion: 0.2.0\nfiles:\n  - { source: persona/USER.md, path: USER.md }\nskills:\n  - { path: skills/treasure }\n${extra}---\nTalk like a pirate.\n`,
  )
  write('tpl/persona/USER.md', 'The captain.\n')
  write('tpl/skills/treasure/SKILL.md', '---\nname: treasure\ndescription: Find treasure\n---\nDig.\n')
}

async function run(args: string[], env: Record<string, string> = { LOOPCLAW_STATE_DIR: join(dir, 'state') }) {
  const stdout = new PassThrough()
  let out = ''
  stdout.on('data', (data: Buffer) => (out += data.toString()))
  const code = await templatesCommand(args, { env, homeDir: dir, cwd: dir, stdout, stderr: new PassThrough() })
  return { code, out }
}

describe('loopclaw templates', () => {
  it('create writes a workspace that a LOOPCLAW_AGENTS agent opens with the template persona and skills', async () => {
    template()
    const { code, out } = await run(['create', './tpl', '--agent', 'pirate'])
    const workspace = join(dir, 'state', 'agents', 'pirate', 'workspace')
    expect(code).toBe(0)
    expect(out).toContain(`LOOPCLAW_AGENTS=pirate=${workspace}`)

    const router = readAgentRouter({ LOOPCLAW_AGENTS: `pirate=${workspace}`, LOOPCLAW_ROUTES: 'slack=pirate' }, '/main')!
    const profile = router.route({ platform: 'slack' })
    expect(profile).toEqual({ id: 'pirate', workspace })
    const persona = readPersonaPrompt(profile.workspace)
    expect(persona).toContain('Talk like a pirate.')
    expect(persona).toContain('The captain.')
    expect(existsSync(join(workspace, 'skills', 'treasure', 'SKILL.md'))).toBe(true)
  })

  it('list shows the agents made from a template and whether LOOPCLAW_AGENTS names them', async () => {
    template()
    await run(['create', './tpl', '--agent', 'pirate'])
    const workspace = join(dir, 'state', 'agents', 'pirate', 'workspace')
    expect((await run(['list'])).out).toBe(`pirate\tpirate-helper@0.2.0\tnot in LOOPCLAW_AGENTS\t${workspace}\n`)
    const named = await run(['list'], { LOOPCLAW_STATE_DIR: join(dir, 'state'), LOOPCLAW_AGENTS: `pirate=${workspace}` })
    expect(named.out).toContain('\tin LOOPCLAW_AGENTS\t')
  })

  it('validate reports a field error naming the file and the field', async () => {
    template('mcpServers:\n  gh: { command: npx, env: { TOKEN: literal-secret } }\n')
    await expect(run(['validate', './tpl'])).rejects.toThrow(/AGENT\.md \(mcpServers\.gh\.env\.TOKEN\): must be a whole \$\{VAR\} reference/)
  })

  it('create says the automations run as the agent and its MCP servers reach them only', async () => {
    template('mcpServers:\n  gh: { command: npx, env: { TOKEN: "${GH_TOKEN}" } }\nautomations:\n  - { id: daily, name: Daily, schedule: { cron: "0 9 * * *" }, message: Report }\n')
    const { out } = await run(['create', './tpl', '--agent', 'pirate'])
    expect(out).toContain('Automations (daily) run on the scheduler as this agent once LOOPCLAW_AGENTS names it; their answers go to the local inbox.')
    expect(out).toContain('Its MCP servers (gh) reach its automations only; a routed chat reply loads neither.')
  })

  it('create refuses a bundled plugin without --accept-plugins and writes nothing', async () => {
    template('plugins:\n  - { path: plugins/pager }\n')
    write('tpl/plugins/pager/PLUGIN.md', '---\nname: pager\nentry: index.js\n---\n')
    write('tpl/plugins/pager/index.js', 'export default {}\n')
    await expect(run(['create', './tpl', '--agent', 'pirate'])).rejects.toThrow(/pass --accept-plugins/)
    expect(existsSync(join(dir, 'state', 'agents', 'pirate'))).toBe(false)
  })

  it('create refuses the id main, an id LOOPCLAW_AGENTS already names, and a missing --agent', async () => {
    template()
    await expect(run(['create', './tpl', '--agent', 'main'])).rejects.toThrow(/not "main"/)
    await expect(run(['create', './tpl', '--agent', 'work'], { LOOPCLAW_STATE_DIR: join(dir, 'state'), LOOPCLAW_AGENTS: 'work=/w' })).rejects.toThrow(/already names agent work/)
    await expect(run(['create', './tpl'])).rejects.toThrow(/expected validate/)
  })

  it('create refuses a workspace that already holds files', async () => {
    template()
    write('taken/keep.txt', 'mine')
    await expect(run(['create', './tpl', '--agent', 'pirate', '--workspace', './taken'])).rejects.toThrow(/not an empty directory/)
    expect(readFileSync(join(dir, 'taken', 'keep.txt'), 'utf8')).toBe('mine')
  })
})
