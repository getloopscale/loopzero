/**
 * `loopzero agent sessions gc` lives in `loopzero-agents/commands` so the apps share it; this file
 * keeps the CLI's import path.
 */
export { formatGcPlan, sessionsGcCommand } from 'loopzero-agents/commands'
