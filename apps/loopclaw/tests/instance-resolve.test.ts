import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { getProfilesRoot } from 'loopzero-sdk/persistence'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { resolveInstance } from '../src/instance.js'

const HOME = '/h'

function refusal(env: Record<string, string>): LoopClawConfigError {
  try {
    resolveInstance(env, { homeDir: HOME })
  } catch (error) {
    expect(error).toBeInstanceOf(LoopClawConfigError)
    return error as LoopClawConfigError
  }
  throw new Error(`resolveInstance accepted ${JSON.stringify(env)}`)
}

/** FR-001 to FR-004 (B-514): which instance LOOPCLAW_PROFILE names, and what it refuses. */
describe('resolveInstance', () => {
  const savedHome = process.env.HOME
  let scratch = ''

  afterEach(() => {
    if (savedHome === undefined) delete process.env.HOME
    else process.env.HOME = savedHome
    if (scratch !== '') rmSync(scratch, { recursive: true, force: true })
    scratch = ''
  })

  it('an unset profile is the instance loopclaw with no overrides', () => {
    for (const env of [{}, { LOOPCLAW_PROFILE: '' }, { LOOPCLAW_PROFILE: '  ' }]) {
      expect(resolveInstance(env, { homeDir: HOME })).toEqual({ label: 'loopclaw', overrides: {} })
    }
  })

  it('a profile selects its directory, workspace, state directory, overrides and label', () => {
    const directory = '/h/.loopzero/profiles/a'
    expect(resolveInstance({ LOOPCLAW_PROFILE: 'a' }, { homeDir: HOME })).toEqual({
      label: 'loopclaw-a',
      profile: 'a',
      directory,
      workspace: `${directory}/workspace`,
      stateDirectory: `${directory}/state`,
      overrides: {
        LOOPZERO_HOME: directory,
        LOOPZERO_AUTH_HOME: directory,
        LOOPCLAW_STATE_DIR: `${directory}/state`,
        LOOPCLAW_WORKSPACE: `${directory}/workspace`,
      },
    })
  })

  it('two profiles on one host keep separate state directories and report distinct labels', () => {
    const a = resolveInstance({ LOOPCLAW_PROFILE: 'a' }, { homeDir: HOME })
    const b = resolveInstance({ LOOPCLAW_PROFILE: 'b' }, { homeDir: HOME })
    expect(a.label).not.toBe(b.label)
    expect(a.stateDirectory).not.toBe(b.stateDirectory)
    expect(a.workspace).not.toBe(b.workspace)
    expect(a.overrides.LOOPZERO_HOME).not.toBe(b.overrides.LOOPZERO_HOME)
  })

  it('the profile directory sits under the SDK profiles root', () => {
    scratch = mkdtempSync(join(tmpdir(), 'loopclaw-resolve-'))
    process.env.HOME = scratch
    const instance = resolveInstance({ LOOPCLAW_PROFILE: 'work' }, { homeDir: scratch })
    expect(dirname(instance.directory ?? '')).toBe(getProfilesRoot())
  })

  it('refuses a profile name outside the pattern without printing it', () => {
    for (const name of ['../x', '/abs', 'A', 'a_b', '-a', 'a'.repeat(17)]) {
      const error = refusal({ LOOPCLAW_PROFILE: name })
      expect(error.message).toBe(
        'LOOPCLAW_PROFILE must be 1 to 16 lowercase letters, digits or hyphens, starting with a letter or digit',
      )
      expect(error.variable).toBe('LOOPCLAW_PROFILE')
    }
    expect(resolveInstance({ LOOPCLAW_PROFILE: 'a'.repeat(16) }, { homeDir: HOME }).label).toBe(`loopclaw-${'a'.repeat(16)}`)
  })

  it('refuses a profile combined with LOOPZERO_HOME, LOOPZERO_AUTH_HOME or LOOPCLAW_STATE_DIR', () => {
    for (const variable of ['LOOPZERO_HOME', 'LOOPZERO_AUTH_HOME', 'LOOPCLAW_STATE_DIR']) {
      const error = refusal({ LOOPCLAW_PROFILE: 'a', [variable]: '/secret-path' })
      expect(error.message).toBe(`LOOPCLAW_PROFILE cannot be combined with ${variable}: unset them or the profile`)
      expect(error.message).not.toContain('/secret-path')
    }
    const both = refusal({ LOOPCLAW_PROFILE: 'a', LOOPZERO_HOME: '/x', LOOPCLAW_STATE_DIR: '/y' })
    expect(both.message).toBe('LOOPCLAW_PROFILE cannot be combined with LOOPZERO_HOME, LOOPCLAW_STATE_DIR: unset them or the profile')
  })

  // B-378: the profile owns the chat sessions' workspace too, so two profiles never share one.
  it('refuses a profile combined with LOOPCLAW_WORKSPACE without printing its value', () => {
    const error = refusal({ LOOPCLAW_PROFILE: 'a', LOOPCLAW_WORKSPACE: '/secret-path' })
    expect(error.message).toBe('LOOPCLAW_PROFILE cannot be combined with LOOPCLAW_WORKSPACE: unset them or the profile')
    expect(error.message).not.toContain('/secret-path')
  })

  it('reports the name before a conflict', () => {
    expect(refusal({ LOOPCLAW_PROFILE: '../x', LOOPZERO_HOME: '/x' }).message).toContain('must be 1 to 16')
  })

  it('resolves a padded profile name to its trimmed form', () => {
    expect(resolveInstance({ LOOPCLAW_PROFILE: '  a  ' }, { homeDir: HOME }).label).toBe('loopclaw-a')
    expect(resolveInstance({ LOOPCLAW_PROFILE: '0' }, { homeDir: HOME }).label).toBe('loopclaw-0')
  })

  it('a blank home variable beside a profile is no conflict', () => {
    expect(resolveInstance({ LOOPCLAW_PROFILE: 'a', LOOPZERO_HOME: ' ' }, { homeDir: HOME }).label).toBe('loopclaw-a')
  })
})
