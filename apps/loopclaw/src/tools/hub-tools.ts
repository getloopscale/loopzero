import type { CustomTool } from 'loopzero-sdk'
import { createGithubTools } from 'loopzero-sdk-tools/github'
import { createHuggingfaceTools } from 'loopzero-sdk-tools/huggingface'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** One hub's client settings: its token, when one is set. Without one the public API is read. */
export interface HubClient {
  readonly token?: string
}

/** Which hubs are on (OC-141, OC-156); an absent one leaves its tools off. */
export interface HubSettings {
  readonly github?: HubClient
  readonly huggingface?: HubClient
}

function switchOn(env: Env, variable: 'LOOPCLAW_GITHUB' | 'LOOPCLAW_HUGGINGFACE'): boolean {
  const value = env[variable]?.trim() ?? ''
  if (value === '') return false
  if (value !== 'on') throw new LoopClawConfigError(`${variable} must be "on" or unset, not "${value}"`, { variable })
  return true
}

function client(token: string | undefined): HubClient {
  const trimmed = token?.trim() ?? ''
  return trimmed === '' ? {} : { token: trimmed }
}

/**
 * `LOOPCLAW_GITHUB=on` offers `github_read`, `github_search`, `github_commits`, `github_actions` and
 * `github_checks`, with `GITHUB_TOKEN` (or `GH_TOKEN`) when set. `LOOPCLAW_HUGGINGFACE=on` offers
 * `huggingface_search`, `huggingface_read` and `huggingface_papers`, with `HF_TOKEN` when set.
 * Unset or empty is off, and any value but `on` refuses the start.
 */
export function readHubSettings(env: Env): HubSettings {
  return {
    ...(switchOn(env, 'LOOPCLAW_GITHUB') ? { github: client(env.GITHUB_TOKEN ?? env.GH_TOKEN) } : {}),
    ...(switchOn(env, 'LOOPCLAW_HUGGINGFACE') ? { huggingface: client(env.HF_TOKEN) } : {}),
  }
}

/** The tokens of the hubs that are on, for the output and reply masks. */
export function hubSecrets(env: Env): string[] {
  const settings = readHubSettings(env)
  return [settings.github?.token, settings.huggingface?.token].filter((token): token is string => token !== undefined)
}

/** The tools of the hubs that are on, each over its own client. */
export function hubTools(settings: HubSettings, fetchImpl?: typeof fetch): CustomTool[] {
  const options = (hub: HubClient) => ({ ...hub, ...(fetchImpl === undefined ? {} : { fetchImpl }) })
  return [
    ...(settings.github === undefined ? [] : createGithubTools(options(settings.github))),
    ...(settings.huggingface === undefined ? [] : createHuggingfaceTools(options(settings.huggingface))),
  ]
}
