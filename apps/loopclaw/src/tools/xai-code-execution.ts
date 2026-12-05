import type { CustomTool } from 'loopzero-sdk'
import { createXaiCodeExecutionTool } from 'loopzero-sdk-tools/xai-code-execution'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** What `code_execution` runs on: the xAI key that pays for it and, when set, the model. */
export interface XaiCodeExecutionSettings {
  readonly apiKey: string
  readonly model?: string
}

/**
 * `LOOPCLAW_XAI_CODE_EXECUTION=on` offers `code_execution` (OC-157), which runs a Python analysis in
 * xAI's sandbox, paid with `XAI_API_KEY` at xAI's price per call. `LOOPCLAW_XAI_CODE_EXECUTION_MODEL`
 * picks the model (default: the SDK's). Unset or empty is off; any value but `on`, or `on` with no
 * key, refuses the start, naming the variable and never a value.
 */
export function readXaiCodeExecutionSettings(env: Env): XaiCodeExecutionSettings | undefined {
  const value = env.LOOPCLAW_XAI_CODE_EXECUTION?.trim() ?? ''
  if (value === '') return undefined
  if (value !== 'on') {
    throw new LoopClawConfigError(`LOOPCLAW_XAI_CODE_EXECUTION must be "on" or unset, not "${value}"`, {
      variable: 'LOOPCLAW_XAI_CODE_EXECUTION',
    })
  }
  const apiKey = env.XAI_API_KEY?.trim() ?? ''
  if (apiKey === '') {
    throw new LoopClawConfigError('LOOPCLAW_XAI_CODE_EXECUTION needs XAI_API_KEY', { variable: 'XAI_API_KEY' })
  }
  const model = env.LOOPCLAW_XAI_CODE_EXECUTION_MODEL?.trim() ?? ''
  return { apiKey, ...(model === '' ? {} : { model }) }
}

/** The xAI key, when `code_execution` is on, for the output and reply masks. */
export function xaiCodeExecutionSecrets(env: Env): string[] {
  const settings = readXaiCodeExecutionSettings(env)
  return settings === undefined ? [] : [settings.apiKey]
}

/** `code_execution` over the configured key; nothing when it is off. */
export function xaiCodeExecutionTools(settings: XaiCodeExecutionSettings | undefined, fetchImpl?: typeof fetch): CustomTool[] {
  if (settings === undefined) return []
  return [
    createXaiCodeExecutionTool({
      apiKey: settings.apiKey,
      ...(settings.model === undefined ? {} : { model: settings.model }),
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
    }),
  ]
}
