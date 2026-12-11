import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { doctorCommand, type DoctorDeps } from '../../packages/loopzero/src/cli/commands/doctor.js'

/**
 * M84 — `loopzero doctor` composes the checks the framework knows.
 *
 * The mechanism (`diagnose`, `renderDiagnosis`, `secretPresence`) comes from
 * `loopzero-agents/doctor`; the LIST is here, because which things to check is what differs per
 * product.
 */

let projectRoot: string
const lines: string[] = []
const write = (text: string): void => {
  lines.push(text)
}

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), 'doctor-'))
  lines.length = 0
})
afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true })
})

describe('the credential check never prints a value', () => {
  it('test_a_present_key_is_reported_WITHOUT_its_value', async () => {
    // The rule the whole command rests on: this output is meant to be pasted into an issue.
    await doctorCommand({ projectRoot, env: { OPENAI_API_KEY: 'sk-VERYSECRET' }, write })
    const report = lines.join('\n')
    expect(report).toContain('OPENAI_API_KEY')
    expect(report).toContain('present')
    expect(report).not.toContain('sk-')
    expect(report).not.toContain('VERYSECRET')
  })

  it('test_no_credential_at_all_FAILS_and_says_what_to_do', async () => {
    const code = await doctorCommand({ projectRoot, env: {}, write })
    expect(code).not.toBe(0)
    expect(lines.join('\n')).toMatch(/OPENROUTER_API_KEY/)
  })

  it('test_the_advice_names_no_command_the_cli_lacks', async () => {
    // getloopscale/loopzero#63: the doctor told a newcomer to run `loopzero auth login`, which the
    // CLI does not have.
    await doctorCommand({ projectRoot, env: {}, write })
    expect(lines.join('\n')).not.toMatch(/auth login/)
  })
})

describe('the credential check follows the model each agent declares', () => {
  // getloopscale/loopzero#65: with only ANTHROPIC_API_KEY set, the doctor passed a scaffold whose
  // agent runs on openrouter/openai/gpt-4o-mini, and the first message then failed.
  const scaffold = (model: string): void => {
    mkdirSync(join(projectRoot, 'src/server/agents'), { recursive: true })
    writeFileSync(
      join(projectRoot, 'loopzero.config.ts'),
      "export default config().agentsDir('src/server/agents')\n",
      'utf8',
    )
    writeFileSync(
      join(projectRoot, 'src/server/agents/chat.ts'),
      `export const policy = 'public'\nexport default AgentBuilder.create().model(process.env.LLM_MODEL ?? '${model}')\n`,
      'utf8',
    )
  }

  it('test_a_key_for_another_provider_FAILS_and_names_the_agent_and_the_key', async () => {
    scaffold('openrouter/openai/gpt-4o-mini')
    const code = await doctorCommand({ projectRoot, env: { ANTHROPIC_API_KEY: 'k' }, write })
    expect(code).not.toBe(0)
    expect(lines.join('\n')).toMatch(/chat.*OPENROUTER_API_KEY|OPENROUTER_API_KEY.*chat/)
  })

  it('test_the_key_of_the_declared_provider_passes', async () => {
    scaffold('openrouter/openai/gpt-4o-mini')
    const code = await doctorCommand({ projectRoot, env: { OPENROUTER_API_KEY: 'k' }, write })
    expect(code).toBe(0)
  })

  it('test_LLM_MODEL_overrides_the_model_the_file_names', async () => {
    scaffold('openrouter/openai/gpt-4o-mini')
    const code = await doctorCommand({
      projectRoot,
      env: { LLM_MODEL: 'anthropic/claude-sonnet-4-5', ANTHROPIC_API_KEY: 'k' },
      write,
    })
    expect(code).toBe(0)
  })
})

describe('the mcp check distinguishes absent from broken', () => {
  it('test_no_mcp_file_is_a_WARNING_not_a_failure', async () => {
    // Most projects use no MCP server. Failing here would make a healthy install exit non-zero, and
    // CI would learn to ignore the command.
    const code = await doctorCommand({ projectRoot, env: { OPENAI_API_KEY: 'k' }, write })
    expect(code).toBe(0)
    expect(lines.join('\n')).toMatch(/no \.mcp\.json/)
  })

  it('test_an_UNPARSEABLE_mcp_file_is_a_failure', async () => {
    // The operator believes it is in effect. Reporting it as merely absent hides that belief.
    writeFileSync(join(projectRoot, '.mcp.json'), '{ broken', 'utf8')
    const code = await doctorCommand({ projectRoot, env: { OPENAI_API_KEY: 'k' }, write })
    expect(code).not.toBe(0)
    expect(lines.join('\n')).toMatch(/unreadable/)
  })

  it('test_a_valid_mcp_file_reports_how_many_servers', async () => {
    writeFileSync(
      join(projectRoot, '.mcp.json'),
      JSON.stringify({ mcpServers: { github: {}, linear: {} } }),
      'utf8',
    )
    await doctorCommand({ projectRoot, env: { OPENAI_API_KEY: 'k' }, write })
    expect(lines.join('\n')).toMatch(/2 server/)
  })
})

describe('subagents are part of "what will this installation do"', () => {
  it('test_defined_subagents_are_named', async () => {
    mkdirSync(join(projectRoot, '.loopzero', 'agents'), { recursive: true })
    writeFileSync(
      join(projectRoot, '.loopzero', 'agents', 'reviewer.md'),
      '---\nname: reviewer\ndescription: reviews\n---\nbody',
      'utf8',
    )
    await doctorCommand({ projectRoot, env: { OPENAI_API_KEY: 'k' }, write })
    expect(lines.join('\n')).toContain('reviewer')
  })
})

describe('a product composes its own checks on top', () => {
  it('test_extra_checks_appear_and_can_fail_the_run', async () => {
    // The list is the product's. Absorbing it would make this a framework for one app.
    //
    // Typed against `DoctorDeps` on purpose: a product composing checks has to be able to NAME this
    // shape, and a test that only ever passed an inline literal would leave the type exported and
    // reachable by nobody — the published-but-unreachable failure this milestone family keeps
    // closing one instance of.
    const deps: DoctorDeps = {
      projectRoot,
      env: { OPENAI_API_KEY: 'k' },
      write,
      extraChecks: [{ name: 'my-thing', status: 'fail', detail: 'not wired' }],
    }
    const code = await doctorCommand(deps)
    expect(code).not.toBe(0)
    expect(lines.join('\n')).toContain('my-thing')
  })
})
