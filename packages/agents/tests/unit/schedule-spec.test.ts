import { describe, expect, it } from 'vitest'

import { parseScheduleSpec, ScheduleSpecError } from '../../src/schedule/schedule-spec.js'

const options = { platforms: ['telegram'], knownPlatforms: ['telegram', 'slack'] }

const refusal = (spec: string, given = options): ScheduleSpecError => {
  try {
    parseScheduleSpec(spec, given)
  } catch (error) {
    if (error instanceof ScheduleSpecError) return error
    throw error
  }
  throw new Error(`parseScheduleSpec accepted ${spec}`)
}

describe('parseScheduleSpec', () => {
  it('reads a 5-field cron and a target whose channel id may hold a colon', () => {
    expect(parseScheduleSpec('  */30 * * * *   telegram:-100:7 ', options)).toEqual({
      cron: '*/30 * * * *',
      target: { platform: 'telegram', channelId: '-100:7' },
    })
  })

  it('reads a cron shorthand', () => {
    expect(parseScheduleSpec('@daily telegram:42', options).cron).toBe('@daily')
  })

  it.each(['telegram:42', '0 9 * * * telegram', '0 9 * * * :42', '0 9 * * * telegram:'])(
    'refuses %j as missing a part',
    (spec) => {
      expect(refusal(spec).detail).toMatch(/^must be "<cron> <platform>:<channelId>"/)
    },
  )

  it('refuses a platform the host does not know, naming the known ones', () => {
    expect(refusal('@daily irc:1').detail).toBe(
      'names platform "irc", which is none of telegram, slack',
    )
  })

  it('refuses a known platform that is not configured', () => {
    expect(refusal('@daily slack:1').detail).toBe(
      'names platform "slack", which is not configured (configured: telegram)',
    )
  })

  it('says none is configured when the list is empty', () => {
    expect(refusal('@daily slack:1', { ...options, platforms: [] }).detail).toContain(
      '(configured: none)',
    )
  })

  it('refuses a cron the SDK rejects, keeping the SDK error as the cause', () => {
    const error = refusal('61 * * * * telegram:1')
    expect(error.detail).toMatch(/^has a cron the scheduler rejects: /)
    expect(error.cause).toBeInstanceOf(Error)
    expect(error.code).toBe('SCHEDULE_SPEC_INVALID')
    expect(error.message).toContain('"61 * * * * telegram:1"')
  })
})
