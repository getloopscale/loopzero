import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/** The `[Unreleased]` section of this app's CHANGELOG, up to the next release heading. */
function unreleased(): string {
  const changelog = readFileSync(join(__dirname, '..', 'CHANGELOG.md'), 'utf8')
  const start = changelog.indexOf('## [Unreleased]')
  const next = changelog.indexOf('\n## [', start + 1)
  return start === -1 ? '' : changelog.slice(start, next === -1 ? undefined : next)
}

/**
 * The channel loop is visible to whoever runs the app (Unbreakable Rule 6), and the app is private,
 * so no changeset records it: the CHANGELOG entry is the record, and this checks it says what an
 * operator needs.
 */
describe('the CHANGELOG', () => {
  it('announces the channel loop', () => {
    const section = unreleased()

    expect(section).toContain('LOOPCLAW_PORT')
    expect(section).toContain('/webhooks/line')
    expect(section).toContain('push API')
    expect(section).toContain('130497')
  })

  // B-371: an operator who does not know LOOPCLAW_OWNERS is required cannot start the instance.
  it('announces the owner policy and the README documents its six variables', () => {
    expect(unreleased()).toContain('B-371')
    expect(unreleased()).toContain('LOOPCLAW_OWNERS')
    const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8')
    for (const variable of [
      'LOOPCLAW_OWNERS',
      'LOOPCLAW_DM_POLICY',
      'LOOPCLAW_GROUP_ACTIVATION',
      'LOOPCLAW_REFUSAL_TEXT',
      'LOOPCLAW_STATE_DIR',
      'LOOPCLAW_BROADCAST_GROUPS',
    ]) {
      expect(readme).toContain(variable)
    }
  })

  it('announces the core tools (B-382)', () => {
    const section = unreleased()

    expect(section).toContain('B-382')
    expect(section).toContain('LOOPCLAW_HOST_TOOLS')
    expect(section).toContain('BRAVE_API_KEY')
    expect(section).toContain('read every file')
  })

  it('announces the digest workflow tool (B-387)', () => {
    const section = unreleased()

    expect(section).toContain('B-387')
    expect(section).toContain('`digest`')
    expect(section).toContain('/control')
  })

  it('announces the install, onboarding, daemon, container and update surface (B-374)', () => {
    const section = unreleased()

    expect(section).toContain('B-374')
    for (const name of ['install.sh', 'loopclaw onboard', 'loopclaw daemon', 'loopclaw update', '--channel', 'Dockerfile', 'LOOPCLAW_CONFIG', 'LOOPCLAW_UPDATE_CHANNEL']) {
      expect(section, name).toContain(name)
    }
    // The two halves this release does not reach are named by their items.
    expect(section).toContain('B-691')
    expect(section).toContain('B-692')
  })

  it('announces the signed triggers, the hook approval gate and /goal (B-397)', () => {
    const section = unreleased()

    expect(section).toContain('B-397')
    for (const name of ['LOOPCLAW_TRIGGERS', '/hooks/<name>', 'x-loopclaw-delivery', 'LOOPCLAW_APPROVED_HOOKS', '/goal', 'LOOPCLAW_GOAL_TOKEN_BUDGET']) {
      expect(section, name).toContain(name)
    }
    const readme = readFileSync(join(__dirname, '..', 'README.md'), 'utf8')
    for (const heading of ['### Triggers', '### Approved hooks', '### Goals']) {
      expect(readme, heading).toContain(heading)
    }
  })
})
