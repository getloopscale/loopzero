// A schedule written as one line of configuration, `<cron> <platform>:<channelId>`, the shape a host
// reads from a variable for a fixed job such as a heartbeat or a report.
import { validateCron } from 'loopzero-sdk/cron'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import type { ScheduleTarget } from './job-store.js'

/** A fixed job's schedule and where its answer goes. */
export interface ScheduleSpec {
  readonly cron: string
  readonly target: ScheduleTarget
}

/**
 * A schedule line that cannot be used. `detail` says why, phrased to follow the name of the
 * setting the line came from (`must be ...`, `names platform ...`), so a host can prefix it with
 * its own variable name. Not retryable.
 */
export class ScheduleSpecError extends LoopZeroAgentError {
  override readonly name = 'ScheduleSpecError'

  constructor(
    readonly spec: string,
    readonly detail: string,
    options: { cause?: unknown } = {},
  ) {
    super(`schedule ${JSON.stringify(spec)} ${detail}`, {
      code: 'SCHEDULE_SPEC_INVALID',
      isRetryable: false,
      cause: options.cause,
    })
  }
}

/** Which platforms a schedule line may name. */
export interface ParseScheduleSpecOptions {
  /** The platforms the host has configured; the target must be one of them. */
  readonly platforms: readonly string[]
  /**
   * Every platform the host knows, configured or not. Given, a platform outside it is refused as
   * unknown rather than as not configured.
   */
  readonly knownPlatforms?: readonly string[]
}

/**
 * Read `<5-field cron or @shorthand> <platform>:<channelId>`: the last space-separated token is the
 * target. Synchronous, so a host can refuse a bad line before it installs anything. Throws
 * {@link ScheduleSpecError} for a missing part, a platform that is unknown or not configured, and a
 * cron the SDK rejects.
 */
export function parseScheduleSpec(spec: string, options: ParseScheduleSpecOptions): ScheduleSpec {
  const refuse = (detail: string, cause?: unknown): ScheduleSpecError =>
    new ScheduleSpecError(spec, detail, cause === undefined ? {} : { cause })
  const tokens = spec.trim().split(/\s+/)
  const targetToken = tokens.pop() ?? ''
  const separator = targetToken.indexOf(':')
  if (tokens.length === 0 || separator <= 0 || separator === targetToken.length - 1) {
    throw refuse(
      'must be "<cron> <platform>:<channelId>", for example "0 9 * * * telegram:-100123"',
    )
  }
  const platform = targetToken.slice(0, separator)
  const { platforms, knownPlatforms } = options
  if (knownPlatforms !== undefined && !knownPlatforms.includes(platform)) {
    throw refuse(
      `names platform ${JSON.stringify(platform)}, which is none of ${knownPlatforms.join(', ')}`,
    )
  }
  if (!platforms.includes(platform)) {
    throw refuse(
      `names platform ${JSON.stringify(platform)}, which is not configured (configured: ${platforms.join(', ') || 'none'})`,
    )
  }
  const cron = tokens.join(' ')
  try {
    validateCron(cron)
  } catch (error) {
    throw refuse(
      `has a cron the scheduler rejects: ${error instanceof Error ? error.message : String(error)}`,
      error,
    )
  }
  return { cron, target: { platform, channelId: targetToken.slice(separator + 1) } }
}
