import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { getProfilesRoot } from '@getloopscale/loopzero-sdk/persistence'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopBotConfigError } from '../src/control-plane/errors.js'
import { resolveInstance } from '../src/instance.js'

const HOME = '/h'

function refusal(env: Record<string, string>): LoopBotConfigError {
  try {
    resolveInstance(env, { homeDir: HOME })
  } catch (error) {
    expect(error).toBeInstanceOf(LoopBotConfigError)
    return error as LoopBotConfigError
  }
  throw new Error(`resolveInstance accepted ${JSON.stringify(env)}`)
}

/** FR-001 to FR-004 (B-514): which instance LOOPBOT_PROFILE names, and what it refuses. */
describe('resolveInstance', () => {
  const savedHome = process.env.HOME
  let scratch = ''

  afterEach(() => {
    if (savedHome === undefined) delete process.env.HOME
    else process.env.HOME = savedHome
    if (scratch !== '') rmSync(scratch, { recursive: true, force: true })
    scratch = ''
  })

  it('an unset profile is the instance loopbot with no overrides', () => {
    for (const env of [{}, { LOOPBOT_PROFILE: '' }, { LOOPBOT_PROFILE: '  ' }]) {
      expect(resolveInstance(env, { homeDir: HOME })).toEqual({ label: 'loopbot', overrides: {} })
    }
  })

  it('a profile selects its directory, workspace, state directory, overrides and label', () => {
    const directory = '/h/.loopzero/profiles/a'
    expect(resolveInstance({ LOOPBOT_PROFILE: 'a' }, { homeDir: HOME })).toEqual({
      label: 'loopbot-a',
      profile: 'a',
      directory,
      workspace: `${directory}/workspace`,
      stateDirectory: `${directory}/state`,
      overrides: {
        LOOPZERO_HOME: directory,
        LOOPZERO_AUTH_HOME: directory,
        LOOPBOT_STATE_DIR: `${directory}/state`,
        LOOPBOT_WORKSPACE: `${directory}/workspace`,
      },
    })
  })

  it('two profiles on one host keep separate state directories and report distinct labels', () => {
    const a = resolveInstance({ LOOPBOT_PROFILE: 'a' }, { homeDir: HOME })
    const b = resolveInstance({ LOOPBOT_PROFILE: 'b' }, { homeDir: HOME })
    expect(a.label).not.toBe(b.label)
    expect(a.stateDirectory).not.toBe(b.stateDirectory)
    expect(a.workspace).not.toBe(b.workspace)
    expect(a.overrides.LOOPZERO_HOME).not.toBe(b.overrides.LOOPZERO_HOME)
  })

  it('the profile directory sits under the SDK profiles root', () => {
    scratch = mkdtempSync(join(tmpdir(), 'loopbot-resolve-'))
    process.env.HOME = scratch
    const instance = resolveInstance({ LOOPBOT_PROFILE: 'work' }, { homeDir: scratch })
    expect(dirname(instance.directory ?? '')).toBe(getProfilesRoot())
  })

  it('refuses a profile name outside the pattern without printing it', () => {
    for (const name of ['../x', '/abs', 'A', 'a_b', '-a', 'a'.repeat(17)]) {
      const error = refusal({ LOOPBOT_PROFILE: name })
      expect(error.message).toBe(
        'LOOPBOT_PROFILE must be 1 to 16 lowercase letters, digits or hyphens, starting with a letter or digit',
      )
      expect(error.variable).toBe('LOOPBOT_PROFILE')
    }
    expect(resolveInstance({ LOOPBOT_PROFILE: 'a'.repeat(16) }, { homeDir: HOME }).label).toBe(`loopbot-${'a'.repeat(16)}`)
  })

  it('refuses a profile combined with LOOPZERO_HOME, LOOPZERO_AUTH_HOME or LOOPBOT_STATE_DIR', () => {
    for (const variable of ['LOOPZERO_HOME', 'LOOPZERO_AUTH_HOME', 'LOOPBOT_STATE_DIR']) {
      const error = refusal({ LOOPBOT_PROFILE: 'a', [variable]: '/secret-path' })
      expect(error.message).toBe(`LOOPBOT_PROFILE cannot be combined with ${variable}: unset them or the profile`)
      expect(error.message).not.toContain('/secret-path')
    }
    const both = refusal({ LOOPBOT_PROFILE: 'a', LOOPZERO_HOME: '/x', LOOPBOT_STATE_DIR: '/y' })
    expect(both.message).toBe('LOOPBOT_PROFILE cannot be combined with LOOPZERO_HOME, LOOPBOT_STATE_DIR: unset them or the profile')
  })

  // B-378: the profile owns the chat sessions' workspace too, so two profiles never share one.
  it('refuses a profile combined with LOOPBOT_WORKSPACE without printing its value', () => {
    const error = refusal({ LOOPBOT_PROFILE: 'a', LOOPBOT_WORKSPACE: '/secret-path' })
    expect(error.message).toBe('LOOPBOT_PROFILE cannot be combined with LOOPBOT_WORKSPACE: unset them or the profile')
    expect(error.message).not.toContain('/secret-path')
  })

  it('reports the name before a conflict', () => {
    expect(refusal({ LOOPBOT_PROFILE: '../x', LOOPZERO_HOME: '/x' }).message).toContain('must be 1 to 16')
  })

  it('resolves a padded profile name to its trimmed form', () => {
    expect(resolveInstance({ LOOPBOT_PROFILE: '  a  ' }, { homeDir: HOME }).label).toBe('loopbot-a')
    expect(resolveInstance({ LOOPBOT_PROFILE: '0' }, { homeDir: HOME }).label).toBe('loopbot-0')
  })

  it('a blank home variable beside a profile is no conflict', () => {
    expect(resolveInstance({ LOOPBOT_PROFILE: 'a', LOOPZERO_HOME: ' ' }, { homeDir: HOME }).label).toBe('loopbot-a')
  })
})
