import { Cron } from 'loopzero-sdk'
import { validateCron, validateCronTimezone } from 'loopzero-sdk/cron'
import { fn, Workflow } from 'loopzero-sdk/workflow'

import { readEveryInterval } from '../schedule/interval-schedule.js'
import { DreamingError } from './errors.js'

/** When scheduled runs fire: an SDK `Cron` job for a cron, this module's own timer for `@every`. */
export interface DreamSchedule {
  register(): Promise<void>
  unregister(): Promise<void>
  nextRunAt(): Promise<number | undefined>
}

/** The `@every` interval of `schedule` in ms, `undefined` for a cron; `DREAMING_CONFIG_INVALID` when refused. */
export function checkSchedule(schedule: string, timezone: string | undefined): number | undefined {
  try {
    const everyMs = readEveryInterval(schedule)
    if (everyMs !== undefined) {
      if (timezone !== undefined)
        throw new Error('a timezone applies to a cron schedule, not to @every')
      return everyMs
    }
    validateCron(schedule)
    if (timezone !== undefined) validateCronTimezone(timezone)
    return undefined
  } catch (error) {
    throw new DreamingError(
      'DREAMING_CONFIG_INVALID',
      `dreaming: schedule "${schedule}" is refused: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    )
  }
}

/** A schedule that calls `fire` on each tick. `fire` never rejects. */
export function createDreamSchedule(input: {
  readonly schedule: string
  readonly timezone: string | undefined
  readonly everyMs: number | undefined
  readonly now: () => number
  readonly fire: () => Promise<void>
}): DreamSchedule {
  const { schedule, timezone, everyMs, now, fire } = input
  let cronId: string | undefined
  let timer: NodeJS.Timeout | undefined
  let nextIntervalAt: number | undefined
  let armed = false

  const armInterval = (): void => {
    if (everyMs === undefined || !armed) return
    nextIntervalAt = now() + everyMs
    timer = setTimeout(() => {
      void fire().finally(armInterval)
    }, everyMs)
    timer.unref()
  }

  return {
    async register() {
      if (everyMs !== undefined) {
        if (!armed) {
          armed = true
          armInterval()
        }
        return
      }
      if (cronId !== undefined) return
      const workflow = Workflow.create({ name: `dreaming-${crypto.randomUUID().slice(0, 8)}` })
        .then(
          fn('dream', () => {
            void fire()
            return 'started'
          }),
        )
        .commit()
      const created = await Cron.create({
        cron: schedule,
        ...(timezone === undefined ? {} : { timezone }),
        name: 'dreaming',
        workflow,
      })
      cronId = created.id
      await Cron.start()
    },
    async unregister() {
      armed = false
      clearTimeout(timer)
      timer = undefined
      nextIntervalAt = undefined
      if (cronId === undefined) return
      await Cron.delete(cronId)
      cronId = undefined
      // `Cron.stop()` is process-global: stop it only when no other SDK job is left.
      if ((await Cron.status()).jobCount === 0) await Cron.stop()
    },
    async nextRunAt() {
      if (everyMs !== undefined) return nextIntervalAt
      if (cronId === undefined) return undefined
      return (await Cron.get(cronId)).nextRunAt
    },
  }
}
