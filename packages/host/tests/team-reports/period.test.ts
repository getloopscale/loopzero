import { describe, expect, it } from 'vitest'

import {
  closedReportPeriod,
  parseReportPeriodKind,
  reportPeriodContaining,
  rollingReportPeriod,
  TeamReportError,
} from '../../src/team-reports/index.js'

const NOW = new Date('2026-12-01T08:00:00Z')

describe('report periods', () => {
  it('closes yesterday as the daily period, UTC midnight to midnight', () => {
    const period = closedReportPeriod('daily', NOW)
    expect(period).toMatchObject({ kind: 'daily', key: '2026-11-30', partial: false })
    expect(period.start.toISOString()).toBe('2026-11-30T00:00:00.000Z')
    expect(period.end.toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('closes last ISO week, Monday first, keyed by ISO week-year', () => {
    const period = closedReportPeriod('weekly', NOW)
    expect(period.key).toBe('2026-W48')
    expect(period.start.toISOString()).toBe('2026-11-23T00:00:00.000Z')
    expect(period.end.toISOString()).toBe('2026-11-30T00:00:00.000Z')
  })

  it('keys the week holding 2027-01-01 by its Thursday year', () => {
    expect(reportPeriodContaining('weekly', new Date('2027-01-01T12:00:00Z'), NOW).key).toBe(
      '2026-W53',
    )
    expect(reportPeriodContaining('weekly', new Date('2026-01-01T12:00:00Z'), NOW).key).toBe(
      '2026-W01',
    )
  })

  it('closes last month', () => {
    const period = closedReportPeriod('monthly', NOW)
    expect(period.key).toBe('2026-11')
    expect(period.start.toISOString()).toBe('2026-11-01T00:00:00.000Z')
    expect(period.end.toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('marks the period still running as partial', () => {
    expect(reportPeriodContaining('daily', NOW, NOW)).toMatchObject({
      key: '2026-12-01',
      partial: true,
    })
  })

  it('covers the last N days up to now for a rolling period', () => {
    const period = rollingReportPeriod(3, NOW)
    expect(period.start.toISOString()).toBe('2026-11-28T08:00:00.000Z')
    expect(period.end).toEqual(NOW)
  })

  it('refuses an unknown kind and an out-of-range rolling period', () => {
    expect(() => parseReportPeriodKind('yearly')).toThrow(TeamReportError)
    expect(parseReportPeriodKind(' Weekly ')).toBe('weekly')
    expect(() => rollingReportPeriod(0, NOW)).toThrow(/1 to 366/)
  })
})
