import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { diagnose, renderDiagnosis, secretPresence, type Check } from 'loopzero-agents/doctor'

import { declaredCredentialOf } from '../../server/agent/provider-resolver.js'
import { scanAgents } from '../../server/scan/agent-scan.js'

/**
 * M84 — `loopzero doctor`: what will this installation actually DO?
 *
 * `loopzero info` answers "does my project parse?". That is not the question an agent product has.
 * The question is which credential will be used, which MCP servers will start, which skills exist —
 * the RESOLVED state, not the declared one.
 *
 * ## Never prints a secret
 *
 * Enforced by `secretPresence` from the primitive: present / absent / unreadable, never a value, a
 * prefix, a truncation or a length. A doctor that printed secrets would be the one command built for
 * support that you must not paste into a support request.
 *
 * ## The list lives here, the mechanism does not
 *
 * `diagnose` / `renderDiagnosis` / `Check` come from `loopzero-agents/doctor`, because every product
 * re-derives them identically. WHICH checks to run is what differs per product — so this file holds
 * the framework's own list, and a product composes its own on top.
 */

/**
 * The injection surface of {@link doctorCommand}.
 *
 * Exported because a product composing its own checks on top needs to name this shape — and because
 * Knip caught it exported from the module and reachable from nothing, which is the same
 * published-but-unreachable failure M67, M73 and M79 each closed one instance of.
 */
export interface DoctorDeps {
  readonly projectRoot?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Where the report goes. Injected so the suite never writes to the real stdout. */
  readonly write?: (text: string) => void
  /** Extra checks a product contributes. Appended after the framework's own. */
  readonly extraChecks?: readonly Check[]
}

const ANY_KEY = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY'] as const
const CONFIG_FILES = [
  'loopzero.config.ts',
  'loopzero.config.mts',
  'loopzero.config.js',
  'loopzero.config.mjs',
]

/** The `agentsDir` the project's config names, read from its text, or the framework default. */
function agentsDirOf(projectRoot: string): string {
  for (const file of CONFIG_FILES) {
    const path = join(projectRoot, file)
    if (!existsSync(path)) continue
    const match = /agentsDir\s*(?:\(\s*|:\s*)['"`]([^'"`]+)['"`]/.exec(readFileSync(path, 'utf8'))
    if (match !== null) return match[1]
  }
  return 'agents'
}

/**
 * The model an agent file declares, as the server will see it: `.model(process.env.X ?? 'id')`
 * takes `X` when it is set, and `.model('id')` or `model: 'id'` take the literal. `undefined` when
 * the model is computed some other way and only running the file would tell.
 */
function declaredModelOf(
  source: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const withEnv = /\.model\(\s*process\.env\.(\w+)\s*\?\?\s*['"`]([^'"`]+)['"`]/.exec(source)
  if (withEnv !== null) {
    const override = env[withEnv[1]]
    return override !== undefined && override.trim() !== '' ? override.trim() : withEnv[2]
  }
  return (/\.model\(\s*['"`]([^'"`]+)['"`]\s*\)/.exec(source) ??
    /\bmodel\s*:\s*['"`]([^'"`]+)['"`]/.exec(source))?.[1]
}

/**
 * The credential each agent will use, reported WITHOUT its value.
 *
 * A model id names its provider, and the server refuses to borrow another provider's key
 * (`resolveProvider`), so a key for some other provider is not a pass: with only
 * `ANTHROPIC_API_KEY` set, a scaffold on `openrouter/openai/gpt-4o-mini` passed here and failed on
 * its first message (getloopscale/loopzero#65). Without an agent whose model can be read, any one
 * of the common keys passes, as before.
 */
function credentialCheck(
  projectRoot: string,
  env: Readonly<Record<string, string | undefined>>,
): Check {
  const needs = new Map<string, string[]>()
  let agents: ReturnType<typeof scanAgents> = []
  try {
    agents = scanAgents(projectRoot, agentsDirOf(projectRoot))
  } catch {
    // A file the scanner refuses is reported by `loopzero dev` and `build` with its reason; this
    // check falls back to the common keys rather than failing on someone else's question.
  }
  for (const agent of agents) {
    const model = declaredModelOf(readFileSync(agent.filePath, 'utf8'), env)
    const envKey = model === undefined ? undefined : declaredCredentialOf(model)?.envKey
    if (envKey === undefined) continue
    needs.set(envKey, [...(needs.get(envKey) ?? []), agent.name])
  }
  if (needs.size > 0) {
    const missing = [...needs].filter(([envKey]) => secretPresence(env[envKey]) !== 'present')
    return missing.length === 0
      ? {
          name: 'credential',
          status: 'ok',
          detail: [...needs]
            .map(([envKey, names]) => `${envKey}: present (${names.join(', ')})`)
            .join('; '),
        }
      : {
          name: 'credential',
          status: 'fail',
          detail: missing
            .map(([envKey, names]) => `${names.join(', ')} needs ${envKey}, which is not set`)
            .join('; '),
        }
  }
  const found = ANY_KEY.find((name) => secretPresence(env[name]) === 'present')
  return found === undefined
    ? {
        name: 'credential',
        status: 'fail',
        detail: `absent — set ${ANY_KEY.join(', ').replace(/, (?=[^,]*$)/, ' or ')} in .env`,
      }
    : { name: 'credential', status: 'ok', detail: `${found}: ${secretPresence(env[found])}` }
}

/** Whether an `.mcp.json` is present, and whether it parses. */
async function mcpCheck(projectRoot: string): Promise<Check> {
  const { readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  try {
    const raw = await readFile(join(projectRoot, '.mcp.json'), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    const count = Object.keys((parsed as { mcpServers?: object }).mcpServers ?? {}).length
    return { name: 'mcp', status: 'ok', detail: `${String(count)} server(s) configured` }
  } catch (error) {
    // An absent file is the common case and NOT a failure — most projects use no MCP server. A file
    // that exists and does not parse IS a failure, because the operator believes it is in effect.
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { name: 'mcp', status: 'warn', detail: 'no .mcp.json — no MCP servers will start' }
      : {
          name: 'mcp',
          status: 'fail',
          detail: `.mcp.json is unreadable: ${(error as Error).message}`,
        }
  }
}

/** Whether `.loopzero/agents/*.md` defines any subagent. */
async function subagentCheck(projectRoot: string): Promise<Check> {
  const { listSubagentNames } = await import('loopzero-agents')
  const names = await listSubagentNames(projectRoot)
  return names.length === 0
    ? { name: 'subagents', status: 'warn', detail: 'none defined in .loopzero/agents/' }
    : { name: 'subagents', status: 'ok', detail: names.join(', ') }
}

/**
 * Run the framework's checks and report.
 *
 * Returns the exit code rather than calling `process.exit`: a command that exits cannot be tested,
 * and a doctor nobody ran is the one thing worse than no doctor.
 */
export async function doctorCommand(deps: DoctorDeps = {}): Promise<number> {
  const projectRoot = deps.projectRoot ?? process.cwd()
  const env = deps.env ?? process.env
  const write =
    deps.write ??
    ((text: string) => {
      process.stdout.write(`${text}\n`)
    })

  const checks: Check[] = [
    credentialCheck(projectRoot, env),
    await mcpCheck(projectRoot),
    await subagentCheck(projectRoot),
    ...(deps.extraChecks ?? []),
  ]

  const diagnosis = diagnose(checks)
  write(renderDiagnosis(diagnosis))
  return diagnosis.exitCode
}
