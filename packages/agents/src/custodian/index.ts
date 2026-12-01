/**
 * `loopzero-agents/custodian`: versioned operational playbooks that only one designated system agent
 * sees. Each playbook follows the same five sections (Gather, Mutate, Repair, Prove, Report); they are
 * defined inline or read from `<dir>/<name>/SKILL.md` folders, and handed to agents as inline skills.
 */
export { CustodianPlaybookError } from './errors.js'
export type { CustodianPlaybookErrorCode } from './errors.js'
export {
  createCustodianSkillSet,
  CUSTODIAN_SECTIONS,
  defineCustodianPlaybook,
  loadCustodianPlaybooks,
} from './playbooks.js'
export type { CustodianPlaybook, CustodianSkillSet, CustodianSkillSetOptions } from './playbooks.js'
