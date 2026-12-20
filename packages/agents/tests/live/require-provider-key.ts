/**
 * The live suite's globalSetup. The guard lives in the published `loopzero-agents/testing` entry;
 * this file keeps the existing import paths and `vitest.live.config.ts` working. Under
 * `LOOPZERO_LIVE_REQUIRED=1` the credential the job's model needs must be set: the login's directory
 * (`LOOPZERO_AUTH_HOME`) on the ChatGPT route, a provider key on any other model.
 */
import { liveCredentialNames } from '../../../../.github/actions/live-model/live-model.mjs'
import { LIVE_KEY_NAMES, requireProviderKeySetup } from '../../src/testing/provider-key.js'

export {
  LIVE_KEY_NAMES,
  MissingProviderKeyError,
  assertProviderKeyWhenRequired,
} from '../../src/testing/provider-key.js'

export default requireProviderKeySetup({ names: liveCredentialNames(process.env, LIVE_KEY_NAMES) })
