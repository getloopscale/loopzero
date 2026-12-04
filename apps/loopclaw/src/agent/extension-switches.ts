import { join } from 'node:path'

import { type ExtensionSwitches, openExtensionSwitches } from 'loopzero-host/operator-console'

type Env = Readonly<Record<string, string | undefined>>

/** The switches of each file, opened once per process so the writer and every agent factory share it. */
const opened = new Map<string, ExtensionSwitches>()

/**
 * Where the runtime switch for skills, plugins and MCP servers is kept (OC-153): the state
 * directory's `extension-switches.json`, else `<workspace>/.loopclaw/extension-switches.json`, the
 * same place the session titles go. Undefined when neither is set (an agent built in a test).
 */
export function extensionSwitchesFile(env: Env): string | undefined {
  const state = env.LOOPCLAW_STATE_DIR?.trim()
  if (state !== undefined && state !== '') return join(state, 'extension-switches.json')
  const workspace = env.LOOPCLAW_WORKSPACE?.trim()
  if (workspace !== undefined && workspace !== '') return join(workspace, '.loopclaw', 'extension-switches.json')
  return undefined
}

/**
 * The instance's switches, read from the file on first use (a bad file throws
 * `ExtensionSwitchesFileError`, which stops the start), and read again whenever the file changes. The
 * agent factories ask them on every turn, so a switch reaches the next turn with no restart.
 */
export function extensionSwitchesOf(env: Env): ExtensionSwitches | undefined {
  const file = extensionSwitchesFile(env)
  if (file === undefined) return undefined
  let switches = opened.get(file)
  if (switches === undefined) {
    switches = openExtensionSwitches(file)
    opened.set(file, switches)
  }
  return switches
}
