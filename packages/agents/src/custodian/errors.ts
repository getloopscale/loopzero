import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/** Why a custodian playbook was refused. Stable and machine-readable. */
export type CustodianPlaybookErrorCode =
  | 'CUSTODIAN_PLAYBOOK_INVALID'
  | 'CUSTODIAN_PLAYBOOK_DUPLICATE'
  | 'CUSTODIAN_PLAYBOOKS_UNREADABLE'

/**
 * A custodian playbook that breaks the workflow contract (a missing field, a bad version, a section
 * missing or out of order, a folder named differently from its playbook), a name given twice, or a
 * playbook folder that cannot be read. The message names the playbook or the file and what is wrong.
 */
export class CustodianPlaybookError extends LoopZeroAgentError {
  override readonly name = 'CustodianPlaybookError'
  declare readonly code: CustodianPlaybookErrorCode

  constructor(
    code: CustodianPlaybookErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, { code, isRetryable: false, ...options })
  }
}
