/**
 * getloopscale/loopzero#71: with no configuration, `loopcode doctor` said `approval: on-request`
 * while the terminal UI's `/status` said `approval: suggest`. Both now print one label that carries
 * the mode the UI uses and the configured policy it comes from.
 */
import { describe, expect, it } from 'vitest'

import { collectChecks } from '../../src/doctor/doctor.js'
import { approvalLabel } from '../../src/config/sandbox-policy.js'

describe('the approval label', () => {
  it('names the mode and the policy it comes from', () => {
    expect(approvalLabel('on-request')).toBe('suggest (approval_policy on-request)')
    expect(approvalLabel('never')).toBe('full-auto (approval_policy never)')
  })

  it('is what the doctor prints', () => {
    const checks = collectChecks({
      cwd: '/workspace',
      trustLevel: 'trusted',
      model: 'openai/gpt-5.6-terra',
      effort: 'medium',
      sandboxMode: 'workspace-write',
      approvalPolicy: 'on-request',
      credential: 'present',
      wired: {
        mcp: { active: [], suppressedByTrust: false },
        skills: { active: [], suppressedByTrust: false },
        hooks: { active: [], suppressedByTrust: false },
      },
    } as Parameters<typeof collectChecks>[0])

    expect(checks.find((c) => c.name === 'approval')?.detail).toBe(
      'suggest (approval_policy on-request)',
    )
  })
})
