import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { type BrowserAccess, createBrowserAccess } from 'loopzero-host/browser-access'
import { ChannelAccountsError, labelledAccounts } from 'loopzero-host/channel-accounts'
import { createQaLab, parseScenarioFile, QaLabError, type ScenarioFile, type ScenarioJudge } from 'loopzero-host/qa-lab'
import {
  createSyntheticChannel,
  type SyntheticChannel,
  syntheticChannelRoutes,
} from 'loopzero-host/synthetic-channel'
import { bearerCheck } from 'loopzero-http/guards'

import type { PartialHandler } from '../control-plane/http-dispatch.js'
import { LoopClawConfigError } from '../control-plane/errors.js'

/** Where the synthetic channel's driving routes are served (OC-161). */
export const SYNTHETIC_PATH = '/synthetic'
/** Where the QA Lab page and its API are served. */
export const QA_LAB_PATH = '/qa-lab'

type Env = Readonly<Record<string, string | undefined>>

/** What `LOOPCLAW_SYNTHETIC_CHANNEL` and `LOOPCLAW_QA_SCENARIOS` ask for. */
export interface QaSettings {
  /** The scenario file the QA Lab lists and runs, resolved; absent when unset. */
  readonly scenariosFile: string | undefined
  /**
   * More synthetic platforms, one per labelled account (`LOOPCLAW_SYNTHETIC_CHANNEL__<ACCOUNT>=on`,
   * OC-81), each driven at `/synthetic/accounts/<account>`: a QA stand-in for a second bot of one platform.
   */
  readonly accounts: readonly string[]
}

/** The path a labelled synthetic account is driven at. */
export function syntheticAccountPath(account: string): string {
  return `${SYNTHETIC_PATH}/accounts/${account}`
}

/** The labelled synthetic accounts: each `LOOPCLAW_SYNTHETIC_CHANNEL__<ACCOUNT>` must be `on` or `off`. */
function readSyntheticAccounts(env: Env, variable: string): string[] {
  let accounts: string[]
  try {
    accounts = labelledAccounts(env, [variable])
  } catch (error) {
    if (error instanceof ChannelAccountsError) throw new LoopClawConfigError(error.message, { variable: error.subject ?? variable })
    throw error
  }
  return accounts.filter((account) => {
    const name = `${variable}__${account.toUpperCase()}`
    const value = env[name]?.trim().toLowerCase() ?? ''
    if (value !== 'on' && value !== 'off') throw new LoopClawConfigError(`${name} must be "on" or "off"`, { variable: name })
    return value === 'on'
  })
}

/**
 * `LOOPCLAW_SYNTHETIC_CHANNEL=on` adds the in-process synthetic chat platform, driven at
 * `/synthetic` and seen in the QA Lab at `/qa-lab`, both behind `LOOPCLAW_CONTROL_TOKEN`.
 * `LOOPCLAW_QA_SCENARIOS` names the scenario file the lab runs. Off (the default) answers
 * `undefined`; any value but `on` or `off`, a scenario file without the channel, or the channel
 * without a control token refuses the start.
 */
export function readQaSettings(env: Env, cwd: string): QaSettings | undefined {
  const variable = 'LOOPCLAW_SYNTHETIC_CHANNEL'
  const value = env[variable]?.trim().toLowerCase() ?? ''
  const scenarios = env.LOOPCLAW_QA_SCENARIOS?.trim() ?? ''
  const accounts = readSyntheticAccounts(env, variable)
  if (value === '' || value === 'off') {
    if (accounts.length > 0)
      throw new LoopClawConfigError(`${variable}__${accounts[0]!.toUpperCase()}=on needs ${variable}=on`, {
        variable: `${variable}__${accounts[0]!.toUpperCase()}`,
      })
    if (scenarios !== '')
      throw new LoopClawConfigError('LOOPCLAW_QA_SCENARIOS needs LOOPCLAW_SYNTHETIC_CHANNEL=on', {
        variable: 'LOOPCLAW_QA_SCENARIOS',
      })
    return undefined
  }
  if (value !== 'on') throw new LoopClawConfigError(`${variable} must be "on" or "off"`, { variable })
  if ((env.LOOPCLAW_CONTROL_TOKEN ?? '') === '')
    throw new LoopClawConfigError(`${variable}=on needs LOOPCLAW_CONTROL_TOKEN: its routes are served behind it`, {
      variable: 'LOOPCLAW_CONTROL_TOKEN',
    })
  return { scenariosFile: scenarios === '' ? undefined : resolve(cwd, scenarios), accounts }
}

/** The channel the settings turn on: the bot's user id is `loopclaw`. */
export function openSyntheticChannel(): SyntheticChannel {
  return createSyntheticChannel({ botUserId: 'loopclaw' })
}

/** The scenario file, read and checked on each call so the lab picks up an edit without a restart. */
export function scenarioFileReader(path: string): () => Promise<ScenarioFile> {
  return async () => {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      throw new QaLabError('scenario_file_invalid', `${path}: cannot be read (${(error as NodeJS.ErrnoException).code ?? 'error'})`)
    }
    return parseScenarioFile(path, text)
  }
}

export interface QaRoutesOptions {
  readonly token: string
  readonly channel: SyntheticChannel
  /** The labelled synthetic accounts, by account; each is driven at `/synthetic/accounts/<account>`, ahead of `/synthetic`. */
  readonly accounts?: ReadonlyMap<string, SyntheticChannel>
  readonly settings: QaSettings
  /** Answers the `judge` steps of the scenario file (`LOOPCLAW_QA_JUDGE_MODEL`). */
  readonly judge?: ScenarioJudge
  /** The instance's browser sessions (OC-129); with them a paired browser opens the lab. */
  readonly browserAccess?: BrowserAccess
  readonly write: (line: string) => void
}

/** `/synthetic` and `/qa-lab` ahead of `next`, both behind the control token. */
export function qaRoutesFirst(options: QaRoutesOptions, next: PartialHandler | undefined): PartialHandler {
  const accepts = bearerCheck(options.token)
  const authorize = (request: Request): boolean => accepts(request.headers.get('authorization') ?? undefined)
  const synthetic = syntheticChannelRoutes(options.channel, { authorize, basePath: SYNTHETIC_PATH })
  const labelled = [...(options.accounts ?? new Map<string, SyntheticChannel>())].map(([account, channel]) =>
    syntheticChannelRoutes(channel, { authorize, basePath: syntheticAccountPath(account) }),
  )
  const given = options.browserAccess
  // The lab's own access routes and cookie path, over the instance's session store and pairing.
  const access =
    given === undefined
      ? undefined
      : createBrowserAccess({
          basePath: QA_LAB_PATH,
          cookieName: 'loopclaw_qa_session',
          sessions: given.sessions,
          ...(given.pairing === undefined ? {} : { pairing: given.pairing }),
        })
  const lab = createQaLab({
    channel: options.channel,
    authorize,
    basePath: QA_LAB_PATH,
    title: 'LoopClaw QA Lab',
    ...(access === undefined ? {} : { access }),
    ...(options.settings.scenariosFile === undefined ? {} : { scenarios: scenarioFileReader(options.settings.scenariosFile) }),
    ...(options.judge === undefined ? {} : { judge: options.judge }),
    onError: (error) => options.write(`qa-lab: ${error instanceof Error ? error.message : String(error)}`),
  })
  return async (request) => {
    for (const route of labelled) {
      const answer = await route(request)
      if (answer !== undefined) return answer
    }
    return (await synthetic(request)) ?? (await lab.handle(request)) ?? next?.(request)
  }
}
