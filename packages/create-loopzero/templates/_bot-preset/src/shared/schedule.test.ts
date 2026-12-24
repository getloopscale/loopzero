import { describe, expect, it } from 'vitest'

import { inWords, toCron } from './schedule'

describe('a schedule picked on screen', () => {
  it.each([
    [{ kind: 'hourly' }, '0 * * * *', 'Every hour'],
    [{ kind: 'daily', time: '08:05' }, '5 8 * * *', 'Every day at 08:05'],
    [{ kind: 'weekdays', time: '18:30' }, '30 18 * * 1-5', 'Every weekday at 18:30'],
    [{ kind: 'weekly', weekday: 0, time: '00:00' }, '0 0 * * 0', 'Every Sunday at 00:00'],
  ] as const)('%o runs as "%s" and reads "%s"', (schedule, cron, words) => {
    expect(toCron(schedule)).toBe(cron)
    expect(inWords(schedule)).toBe(words)
  })
})
