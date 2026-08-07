import { CODEX_PROVIDER } from '@getloopscale/loopzero-agents/auth'
import type { CredentialStoreConfig, OAuthProviderConfig } from '@getloopscale/loopzero-agents/auth'

import { ENV_HOME } from '../config/index.js'

const REL_DIR = '.agent-builder'
const REL_FILE = 'auth.json'
const HOME_ENV = ENV_HOME

export const OPENAI_OAUTH_CONFIG: OAuthProviderConfig = CODEX_PROVIDER.oauth

export function credentialStore(home: string): CredentialStoreConfig {
  return { home, dirName: REL_DIR, fileName: REL_FILE, homeEnvVar: HOME_ENV }
}
