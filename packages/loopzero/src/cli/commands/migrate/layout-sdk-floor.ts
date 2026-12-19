import { satisfiesSdkRange } from '../../../server/agent/sdk-compat.js'

/** The first `loopzero-sdk` that exports the state and user roots this migration moves state to. */
const SDK_READS_STATE_ROOT = '0.15.0'

const FIX = `Run npm install loopzero-sdk@^${SDK_READS_STATE_ROOT}, then run it again.`

/**
 * Why `loopzero migrate layout` cannot run on the installed `loopzero-sdk`, or `undefined` when it
 * can. The CLI checks this before it loads the migration: that module imports `stateRoot` from
 * `loopzero-sdk/persistence`, which an older SDK does not export, and the failed import names
 * neither the installed version nor the fix.
 */
export function layoutSdkRefusal(sdkVersion: string | undefined): string | undefined {
  if (sdkVersion === undefined) {
    return `loopzero migrate layout needs loopzero-sdk ${SDK_READS_STATE_ROOT} or later, and this project has none installed. ${FIX}`
  }
  if (satisfiesSdkRange(sdkVersion, `>=${SDK_READS_STATE_ROOT} <1.0.0`)) return undefined
  return `loopzero migrate layout needs loopzero-sdk ${SDK_READS_STATE_ROOT} or later, which keeps runtime state outside the project; this project has loopzero-sdk ${sdkVersion}. ${FIX}`
}
