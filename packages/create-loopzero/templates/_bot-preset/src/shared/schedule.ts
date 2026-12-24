import type { BotRoutineSchedule } from 'loopzero-ui'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

/** The five-field cron expression the scheduler runs. */
export function toCron(schedule: BotRoutineSchedule): string {
  if (schedule.kind === 'hourly') return '0 * * * *'
  const [hour, minute] = schedule.time.split(':').map(Number)
  const at = `${minute} ${hour} * *`
  switch (schedule.kind) {
    case 'daily':
      return `${at} *`
    case 'weekdays':
      return `${at} 1-5`
    case 'weekly':
      return `${at} ${schedule.weekday}`
  }
}

/** The same schedule as a person reads it. */
export function inWords(schedule: BotRoutineSchedule): string {
  switch (schedule.kind) {
    case 'hourly':
      return 'Every hour'
    case 'daily':
      return `Every day at ${schedule.time}`
    case 'weekdays':
      return `Every weekday at ${schedule.time}`
    case 'weekly':
      return `Every ${DAYS[schedule.weekday]} at ${schedule.time}`
  }
}
