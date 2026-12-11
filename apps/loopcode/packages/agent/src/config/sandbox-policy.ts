import type { ApprovalPolicy } from './config.js'

export function approvalModeFor(policy: ApprovalPolicy): 'suggest' | 'auto-edit' | 'full-auto' {
  switch (policy) {
    case 'untrusted':
    case 'on-request':
      return 'suggest'
    case 'never':
      return 'full-auto'
  }
}

/**
 * How the doctor and `/status` print the approval setting: the mode the terminal UI uses, then the
 * `approval_policy` it comes from. The two vocabularies used to appear one per surface, so the
 * doctor said `on-request` where the UI said `suggest` for the same setting
 * (getloopscale/loopzero#71).
 */
export function approvalLabel(policy: ApprovalPolicy): string {
  return `${approvalModeFor(policy)} (approval_policy ${policy})`
}
