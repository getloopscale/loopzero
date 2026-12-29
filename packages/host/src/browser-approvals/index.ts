/**
 * `loopzero-host/browser-approvals`: what a page in an agent's browser is about to send waits for a
 * person. It sits on `startBrowserGate`, below the page, so it makes no difference whether the agent
 * clicked a button or a page tricked it into one.
 */
export { createBrowserApprovals } from './browser-approvals.js'
export type {
  BrowserApprovalRecord,
  BrowserApprovalRequest,
  BrowserApprovalRules,
  BrowserApprovals,
  BrowserApprovalsOptions,
  StoppedByItself,
} from './browser-approvals.js'
