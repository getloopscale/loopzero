import { join } from 'node:path'

import {
  configureApprovalRegistry,
  createDurableApprovalRegistry,
  createFileApprovalStore,
  type StoredApproval,
} from 'loopzero/server/agent'

import { DATA_DIR } from './store.js'

/** How long a request waits for the owner. After that it counts as a no. */
export const APPROVAL_WAIT_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Requests are files, so one that a routine raised at 8:00 is still there after lunch and after a
 * restart. The run that asked has already ended by then: the answer starts a new turn.
 */
const store = createFileApprovalStore(join(DATA_DIR, 'approvals'))
configureApprovalRegistry(createDurableApprovalRegistry(store))

export async function requestsOf(sessionId: string): Promise<StoredApproval[]> {
  const now = Date.now()
  return (await store.list()).filter(
    (one) => one.sessionId === sessionId && one.expiresAt > now && one.answer === undefined,
  )
}

export async function dropRequests(sessionId: string): Promise<void> {
  for (const one of await store.list()) {
    if (one.sessionId === sessionId) await store.delete(one.approvalId)
  }
}
