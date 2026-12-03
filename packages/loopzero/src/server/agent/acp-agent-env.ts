/**
 * The environment an ACP coding agent can be given in place of the host's: the variables a program
 * needs to run (the SDK sandbox allowlist), plus the locale, the login name, the time zone and the XDG
 * base directories, so an agent that keeps its own login under `HOME` or `XDG_CONFIG_HOME` still
 * finds it. Nothing else is copied: the model key, channel tokens and any other host secret stay out.
 */
import { delimiter, isAbsolute } from 'node:path'

import { allowlistedEnv } from 'loopzero-agents/sandbox'

/** Kept beside the sandbox allowlist; none of them carries a secret. */
const ACP_AGENT_EXTRA_VARIABLES: readonly string[] = [
  'LOGNAME',
  'TZ',
  'LC_MESSAGES',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
]

/**
 * The environment for `createACPTool({ env })` built from `source` (default `process.env`): the SDK
 * sandbox allowlist (`PATH`, `HOME`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TERM`, `USER`, `TMPDIR`, `SHELL`)
 * plus `LOGNAME`, `TZ`, `LC_MESSAGES` and the four XDG base directories, each copied only when set.
 * `PATH` keeps only its absolute entries, and is left out when none is absolute, so a bare command
 * never resolves in the agent's working directory.
 *
 * This keeps secrets out of what the agent and its children inherit. It is not a boundary: the agent
 * runs as the host user and can still read the host's environment from `/proc/<pid>/environ`.
 *
 * @public
 */
export function acpAgentEnv(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env: Record<string, string> = { ...allowlistedEnv(source) }
  for (const name of ACP_AGENT_EXTRA_VARIABLES) {
    const value = source[name]
    if (value !== undefined) env[name] = value
  }
  // An empty `PATH=` is itself one empty entry, so no absolute entry means no `PATH` at all.
  const searched = (source.PATH ?? '').split(delimiter).filter((entry) => isAbsolute(entry))
  if (searched.length === 0) delete env.PATH
  else env.PATH = searched.join(delimiter)
  return env
}
