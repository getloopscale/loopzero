import type { Check } from 'loopzero-agents/doctor'

import { resolveControlHost, parseListenerPort, isLoopback } from '../control-plane/bind.js'
import { modelCredential } from '../control-plane/settings.js'

/**
 * The checks of `loopclaw doctor` that leave the machine or knock on the running instance
 * (getloopscale/loopzero#59): one authenticated key lookup at the provider, which costs nothing and
 * runs no model, and a `GET /health` on the listener. `--offline` skips both. A failure to reach
 * either is a warning: doctor cannot tell a bad key from a missing network then. No check holds a value.
 */

/** OpenRouter's key lookup: who the key is, its spending limit, whether the account ever bought credit. */
export const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key'

const TIMEOUT_MS = 5_000

interface KeyInfo {
  readonly limit_remaining?: number | null
  readonly is_free_tier?: boolean
}

function errorCode(error: unknown): string {
  const cause = (error as { cause?: { code?: unknown } }).cause
  if (typeof cause?.code === 'string') return cause.code
  return error instanceof Error ? error.name : 'unknown error'
}

/** The model key against OpenRouter, for a key that reaches the model through it; nothing for any other key. */
async function modelKeyCheck(env: NodeJS.ProcessEnv, send: typeof fetch): Promise<Check | undefined> {
  let credential: ReturnType<typeof modelCredential>
  try {
    credential = modelCredential(env)
  } catch {
    return undefined // the offline model check already failed on it
  }
  if (credential.origin !== 'shared') return undefined
  let response: Response
  try {
    response = await send(OPENROUTER_KEY_URL, {
      headers: { authorization: `Bearer ${credential.modelKey}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    return {
      name: 'model key',
      status: 'warn',
      detail: `could not reach OpenRouter to test the key (${errorCode(error)}); run doctor --offline to skip this check`,
    }
  }
  if (response.status === 401 || response.status === 403) {
    return { name: 'model key', status: 'fail', detail: `OpenRouter refused the key (HTTP ${response.status}); set a valid OPENROUTER_API_KEY or LOOPZERO_API_KEY` }
  }
  if (!response.ok) {
    return { name: 'model key', status: 'warn', detail: `OpenRouter answered the key lookup with HTTP ${response.status}` }
  }
  const info = ((await response.json().catch(() => ({}))) as { data?: KeyInfo }).data ?? {}
  if (typeof info.limit_remaining === 'number' && info.limit_remaining <= 0) {
    return { name: 'model key', status: 'fail', detail: "the key's spending limit is used up; raise it on openrouter.ai or use another key" }
  }
  if (info.is_free_tier === true && !credential.model.endsWith(':free')) {
    return {
      name: 'model key',
      status: 'warn',
      detail: 'OpenRouter accepted the key, but the account never bought credit: a paid model answers HTTP 402 (no credit). Add credit, or pick a model ending in :free',
    }
  }
  return { name: 'model key', status: 'ok', detail: 'OpenRouter accepted the key' }
}

/** Whether a LoopClaw answers on the configured listener, and the command that starts it when none does. */
async function runningCheck(env: NodeJS.ProcessEnv, send: typeof fetch): Promise<Check | undefined> {
  let host: string
  let port: number
  try {
    host = resolveControlHost(env)
    port = parseListenerPort(env.LOOPCLAW_PORT)
  } catch {
    return undefined // the settings check already failed on it
  }
  // A wildcard bind answers on the loopback too; a named address is asked directly.
  const target = host === '0.0.0.0' || host === '::' || isLoopback(host) ? '127.0.0.1' : host
  const where = `${target.includes(':') ? `[${target}]` : target}:${port}`
  try {
    const response = await send(`http://${where}/health`, { signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (response.ok) return { name: 'running', status: 'ok', detail: `LoopClaw answers on ${where}` }
    return { name: 'running', status: 'warn', detail: `${where} answered /health with HTTP ${response.status}: something other than LoopClaw may hold the port` }
  } catch {
    return { name: 'running', status: 'warn', detail: `nothing answers on ${where}; start LoopClaw with: loopclaw start` }
  }
}

export async function onlineChecks(env: NodeJS.ProcessEnv, send: typeof fetch): Promise<Check[]> {
  const checks = await Promise.all([modelKeyCheck(env, send), runningCheck(env, send)])
  return checks.filter((check): check is Check => check !== undefined)
}
