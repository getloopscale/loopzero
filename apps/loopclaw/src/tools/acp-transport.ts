import { delimiter, isAbsolute } from 'node:path'

import { allowlistedEnv } from 'loopzero-agents/sandbox'

import { NodeAcpTransport, type AcpToolConfig, type AcpToolTransport } from 'loopzero/server/agent'

/**
 * The environment an ACP agent receives: the framework's allowlist (`allowlistedEnv`) plus the locale
 * and XDG variables, with `PATH` cut to its absolute entries. None of it carries a secret: the model
 * key, the channel tokens and the `/control` bearer token stay out. `HOME` stays so an agent that
 * keeps its own login in its home directory still finds it.
 *
 * This keeps the secrets out of the environment the agent receives and passes to its children. It
 * is not a boundary: the agent runs as the LoopClaw user, so it can still read LoopClaw's own
 * environment from `/proc/<pid>/environ`, as the README says.
 */
export function acpAgentEnv(source: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const env = keptEnv(source)
  // An empty `PATH=` is itself one empty entry, so no absolute entry means no `PATH` at all.
  const searched = absolutePathEntries(source)
  if (searched.length === 0) delete env.PATH
  else env.PATH = searched.join(delimiter)
  return env
}

/** The framework allowlist plus the variables LoopClaw has always kept: `LOGNAME`, `TZ`, `LC_MESSAGES` and the XDG directories. */
export function keptEnv(source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = { ...allowlistedEnv(source) }
  for (const name of EXTRA_VARIABLES) {
    const value = source[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

const EXTRA_VARIABLES: readonly string[] = ['LOGNAME', 'TZ', 'LC_MESSAGES', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']

/**
 * The transport of one ACP call: the framework's `NodeAcpTransport`, spawned with `config.env`
 * (default `acpAgentEnv()`). It looks a bare command up on the absolute entries of that environment's
 * `PATH` only, so an empty or relative entry never resolves in the agent's working directory, the
 * tool root (B-706), and it reports a command that is not an executable file closed, naming the
 * command as configured, before anything is spawned.
 */
export function agentTransport(config: AcpToolConfig): AcpToolTransport {
  return new NodeAcpTransport(config.command, [...(config.args ?? [])], config.cwd, config.env ?? acpAgentEnv())
}

/** The absolute entries of LoopClaw's `PATH`; an empty entry, `.` or `bin` would resolve in the tool root. */
function absolutePathEntries(source: Readonly<Record<string, string | undefined>> = process.env): string[] {
  return (source.PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir))
}
