import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent, type AgentOptions, type Plugin } from 'loopzero-sdk'
import { createAdvisor, type AdvisorModel, type AdvisorReview } from 'loopzero-agents/advisor'

import { LoopClawConfigError } from '../control-plane/errors.js'
import type { BindEnvironment } from '../control-plane/bind.js'
import { requireModel } from '../control-plane/settings.js'
import { toSdkAgentOptions } from './create-agent.js'
import { createHookApprovalGate } from './hook-approval.js'

/**
 * `LOOPCLAW_ADVISOR=on` (OC-123): every agent a `/control` turn builds, and the workers it starts,
 * carry the framework's advisor (`loopzero-agents/advisor`). While a run works, a second call on
 * the session's own model reviews it when the same tool call fails twice or every fifteen tool
 * calls, at most twice a run, and a short correction is appended to the tool result the agent
 * reads next. Each review writes one line with its outcome, tokens and cost. Unset or `off`: none.
 *
 * The same variable also turns on the chat advisor of `channels/advisor.ts`, which reviews a chat
 * turn before it answers; this one reviews the tool loop while it runs.
 */
export const RUN_ADVISOR_VARIABLE = 'LOOPCLAW_ADVISOR'

/** Whether the advisor is on; any value but `on`, `off` or blank refuses the start. */
export function runAdvisorEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env[RUN_ADVISOR_VARIABLE]?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return false
  if (value === 'on') return true
  throw new LoopClawConfigError(`${RUN_ADVISOR_VARIABLE} must be "on" or "off"`, { variable: RUN_ADVISOR_VARIABLE })
}

/**
 * The reviewer: one turn on `LOOPCLAW_MODEL` with its key, no tool, no memory, no hook, and a
 * transcript in a temporary directory removed afterwards.
 */
export function sessionModelReviewer(env: BindEnvironment): AdvisorModel {
  return async (prompt, signal) => {
    const { model, modelKey, keyPool } = requireModel(env)
    const sessionDir = mkdtempSync(join(tmpdir(), 'loopclaw-advisor-'))
    try {
      const agent = await Agent.create(
        toSdkAgentOptions({
          model,
          apiKey: modelKey,
          ...(keyPool === undefined ? {} : { keyPool }),
          withheldBuiltinTools: ['shell'],
          memory: { enabled: false },
          systemPrompt: '',
          local: { hooks: createHookApprovalGate(new Set()), sessionDir },
        }) as unknown as AgentOptions,
      )
      try {
        const outcome = await (await agent.send(prompt, { signal })).wait()
        if (outcome.status !== 'finished') {
          throw new Error(`the review ended ${outcome.status}${outcome.error === undefined ? '' : `: ${outcome.error.message}`}`)
        }
        return {
          text: outcome.result ?? '',
          ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
          ...(outcome.cost === undefined ? {} : { cost: outcome.cost }),
        }
      } finally {
        await (agent as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.()
      }
    } finally {
      rmSync(sessionDir, { recursive: true, force: true })
    }
  }
}

/** One log line per review: what triggered it, how it ended, and what it cost. Never the request or the tool output. */
export function describeReview(review: AdvisorReview): string {
  const tokens =
    review.usage === undefined
      ? 'tokens n/a'
      : `tokens in ${String(review.usage.inputTokens)} (cache read ${String(review.usage.cacheReadTokens ?? 0)}) out ${String(review.usage.outputTokens)}`
  const amount = review.cost?.amountUsd
  const cost = amount === undefined ? 'cost n/a' : `cost ${review.cost?.status === 'estimated' ? '~' : ''}$${amount.toFixed(4)}`
  const detail = review.outcome === 'failed' ? `: ${review.error ?? ''}` : review.outcome === 'correction' ? (review.delivered ? ': delivered' : ': not delivered') : ''
  return `advisor: run ${review.runId} ${review.trigger} -> ${review.outcome}${detail} (review ${String(review.reviewsInRun)}, ${String(review.durationMs)} ms, ${tokens}, ${cost})`
}

/**
 * Read `LOOPCLAW_ADVISOR` once (a bad value refuses the start) and return what adds the advisor to
 * an agent's options: a fresh advisor per agent, because its state is per instance. While off it
 * returns the options unchanged. `review` and `write` default to the session model and standard
 * error; tests pass their own.
 */
export function runAdvisorFor(
  env: BindEnvironment,
  review: AdvisorModel = sessionModelReviewer(env),
  write: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
): <T extends { readonly plugins?: Plugin[] }>(options: T) => T {
  if (!runAdvisorEnabled(env)) return (options) => options
  return (options) => {
    const advisor = createAdvisor({ review, onReview: (entry) => write(describeReview(entry)) })
    return { ...options, plugins: [...(options.plugins ?? []), advisor.plugin] }
  }
}
