// B-396 (OC-85) — the heartbeat: a job kept out of the store, on `LOOPCLAW_HEARTBEAT`, whose prompt
// is `<workspace>/HEARTBEAT.md` read on each fire. An absent or blank file calls no model.
import { join } from 'node:path'

import { fileTransientJob, parseScheduleSpec, ScheduleSpecError } from 'loopzero-agents/tools'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { PLATFORMS } from '../channels/platforms.js'
import type { TransientSchedule } from './scheduler-wiring.js'

/** The file whose text is the heartbeat's prompt, in the workspace. Exported for its tests and the live check. */
export const HEARTBEAT_FILE = 'HEARTBEAT.md'

const VARIABLE = 'LOOPCLAW_HEARTBEAT'

export interface HeartbeatSettings {
  readonly cron: string
  readonly target: { readonly platform: string; readonly channelId: string }
}

/**
 * Read `LOOPCLAW_HEARTBEAT`: `<5-field cron or @shorthand> <platform>:<channelId>`, the last
 * space-separated token being the target, whose platform must be one of `configured` (a heartbeat
 * to a platform with no adapter would pay for a model run on every fire and send nothing). Unset or
 * blank: no heartbeat. Synchronous, so the start refuses a malformed value before it installs
 * anything (`LoopClawConfigError` naming the variable).
 */
export function readHeartbeatSettings(
  env: Readonly<Record<string, string | undefined>>,
  configured: readonly string[],
): HeartbeatSettings | undefined {
  return readScheduleVariable(VARIABLE, env, configured)
}

/**
 * `<cron> <platform>:<channelId>` read from the variable `variable` with the framework's
 * `parseScheduleSpec`; shared with the team report. Unset or blank: `undefined`.
 */
export function readScheduleVariable(
  variable: string,
  env: Readonly<Record<string, string | undefined>>,
  configured: readonly string[],
): HeartbeatSettings | undefined {
  const value = env[variable]?.trim()
  if (value === undefined || value === '') return undefined
  try {
    return parseScheduleSpec(value, {
      platforms: configured,
      knownPlatforms: PLATFORMS.map((spec) => spec.platform),
    })
  } catch (error) {
    if (!(error instanceof ScheduleSpecError)) throw error
    throw new LoopClawConfigError(`${variable} ${error.detail}`, { variable })
  }
}

/** The heartbeat as a transient schedule: its prompt is the workspace's `HEARTBEAT.md`, read on each fire. */
export function heartbeatJob(workspace: string, settings: HeartbeatSettings): TransientSchedule {
  const { job, transient } = fileTransientJob({
    id: 'heartbeat',
    cron: settings.cron,
    target: settings.target,
    file: join(workspace, HEARTBEAT_FILE),
  })
  return { id: job.id, cron: job.cron, target: job.target, prompt: transient.prompt }
}
