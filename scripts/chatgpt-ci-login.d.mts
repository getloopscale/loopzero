/**
 * Types for `chatgpt-ci-login.mjs`, so the root test imports it without a suppression. The script
 * stays `.mjs` because the workflows run it through plain `node`, with no build.
 */
import type { OAuthProviderConfig } from 'loopzero-sdk/auth'

export const RENEW_WITHIN_MS: number
export const JOB_MIN_LEFT_MS: number
export const RENEWER_WORKFLOW: string

export function renewLogin(
  dir: string,
  deps: { oauth: OAuthProviderConfig; fetch: typeof fetch; now: number; force?: boolean },
): Promise<{ renewed: boolean; expires: number }>

export function loginForJob(dir: string, now: number): { expires: number }
