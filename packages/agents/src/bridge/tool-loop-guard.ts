import type { Plugin, PostToolCallContext, PreToolCallContext } from 'loopzero-sdk'

type GeneralPlugin = Extract<Plugin, { kind: 'general' }>

/**
 * What the guard found. `argument_churn`: one tool failed `calls` times in a row, called with
 * `distinctArguments` different argument sets, so the model is guessing arguments. `no_progress`:
 * the last `calls` tool calls of the run each returned a result the run had already seen for the
 * same tool and arguments, so the run is going round in circles.
 */
export type ToolLoopDetection =
  | {
      readonly kind: 'argument_churn'
      readonly tool: string
      readonly calls: number
      readonly distinctArguments: number
      readonly runId: string
    }
  | {
      readonly kind: 'no_progress'
      readonly tool: string
      readonly calls: number
      readonly runId: string
    }

export interface ToolLoopGuardOptions {
  /**
   * Consecutive failed calls of one tool, with at least two different argument sets, after which
   * the next call of that tool is blocked for the rest of the run. `false` turns the detector off.
   * Default 2: the SDK ends a run with `status: "error"` after three rounds in a row with a failed
   * tool call, so a block on the third guess is what lets the model answer instead.
   */
  readonly argumentChurnLimit?: number | false
  /**
   * Consecutive tool calls (any tool) whose tool, arguments and result were all seen earlier in the
   * run, after which every further tool call of the run is blocked. `false` turns it off. Default 5.
   */
  readonly noProgressLimit?: number | false
  /** The text the model reads in place of the blocked call's result. */
  readonly message?: (detection: ToolLoopDetection) => string
  /** Called once per detection, when it first blocks a call; an observer for logs and metrics. */
  readonly onDetect?: (detection: ToolLoopDetection) => void
  /** How many runs keep state at once; the oldest is forgotten. Default 32. */
  readonly runs?: number
  /**
   * The longest a call waits for calls of the same tool already running in its batch, in
   * milliseconds. Default 30 000. The wait ends sooner in every normal case; the bound is only
   * reached when a plugin or operator hook after this one vetoed a call it waits on, so that call
   * never reports a result, or when the calls it waits on run longer than this.
   */
  readonly batchWaitMs?: number
}

/** A call the guard let through whose result has not come back yet. */
interface RunningCall {
  readonly args: string
  readonly settled: Promise<void>
  readonly settle: () => void
}

interface ToolStreak {
  failures: number
  readonly argumentSets: Set<string>
}

interface RunState {
  readonly seen: Set<string>
  readonly streaks: Map<string, ToolStreak>
  repeatedResults: number
  readonly churned: Map<string, ToolLoopDetection>
  stalled: ToolLoopDetection | undefined
  /** Calls let through and still running, per tool: the calls of one batch run side by side. */
  readonly running: Map<string, RunningCall[]>
}

/** UTF-16 code unit order, independent of the locale, so the same keys always sort the same way. */
function compareKeys(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/** JSON with object keys sorted, so `{a, b}` and `{b, a}` are the same arguments. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => compareKeys(a, b))
    const members = entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
    return `{${members.join(',')}}`
  }
  // The values JSON.stringify returns undefined for.
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return 'undefined'
  }
  return JSON.stringify(value)
}

/**
 * A failed call: a non-zero exit code, which the SDK reports for a tool that threw, or a result
 * that is a JSON object with `ok: false`, the shape the framework's own tools return for a refusal
 * such as `{"ok":false,"error":"not_found"}`.
 */
function failed(result: PostToolCallContext['result']): boolean {
  if (typeof result.exitCode === 'number' && result.exitCode !== 0) return true
  const text = result.stdout.trimStart()
  if (!text.startsWith('{')) return false
  try {
    const parsed: unknown = JSON.parse(text)
    return (
      typeof parsed === 'object' && parsed !== null && (parsed as { ok?: unknown }).ok === false
    )
  } catch {
    // Text that starts like JSON but is not: an ordinary result, so not a failure.
    return false
  }
}

function limitOf(
  name: string,
  value: number | false | undefined,
  fallback: number,
): number | undefined {
  if (value === false) return undefined
  const limit = value ?? fallback
  if (!Number.isInteger(limit) || limit < 2) {
    throw new RangeError(
      `createToolLoopGuard: ${name} must be an integer >= 2 or false, got ${String(value)}`,
    )
  }
  return limit
}

function defaultMessage(detection: ToolLoopDetection): string {
  if (detection.kind === 'argument_churn') {
    return `Blocked: \`${detection.tool}\` failed ${String(detection.calls)} times in a row with ${String(detection.distinctArguments)} different argument sets, so more guesses will not help. Stop calling \`${detection.tool}\` in this turn: tell the person what failed and ask for what you need.`
  }
  return `Blocked: the last ${String(detection.calls)} tool calls returned only results already seen in this turn, so the turn is not making progress. Call no more tools in this turn: answer with what you have and say what is still missing.`
}

/**
 * A plugin that stops two tool loops the SDK's repeat guard (`sendDefaults.doomLoop`) does not see,
 * because their arguments differ from call to call or their pattern spans several tools:
 *
 * - **argument churn**: one tool fails `argumentChurnLimit` times in a row, called with at least two
 *   different argument sets (the model guessing a path, an id or a flag). The next call of that tool
 *   is blocked for the rest of the run; other tools still run. A success of the tool resets its count.
 * - **no progress**: `noProgressLimit` consecutive calls each return the result the run already got
 *   for the same tool and arguments (polling that never changes, or A, B, A, B). Every later tool
 *   call of the run is blocked, so the model has to answer. A call with a new result resets the count.
 *
 * A block is a `pre_tool_call` veto: the model reads `message` as the call's result and the run goes
 * on. State is kept per run id and forgotten after `runs` newer runs, so one instance may serve one
 * agent across its turns; a new turn starts clean.
 *
 * How it differs from the SDK's own consecutive guard: that one stops the whole run (the person gets
 * its fixed sentence, not an answer) and counts churn only while the result stays byte-identical, so
 * a failure that names the argument it failed on (`not_found` for each guessed path) never trips it,
 * and a cycle through two tools resets it on every switch.
 *
 * Inside one batch (several calls the model asked for in one step, which the SDK runs side by
 * side) a call of a tool that already has `argumentChurnLimit` calls running waits for their
 * results before it is decided, and so does a call that repeats a running call's arguments. A
 * batch of guesses is then stopped at the same call as the same guesses made one per step; the
 * price is that calls of one tool past that limit run one after another rather than together.
 *
 * Blind spots, by design: a failure is a non-zero exit code or an `ok: false` JSON result, so a tool
 * that reports an error in prose is not counted as failing; results are compared byte for byte, so a
 * result that carries a timestamp always reads as new.
 */
export function createToolLoopGuard(options: ToolLoopGuardOptions = {}): GeneralPlugin {
  const churnLimit = limitOf('argumentChurnLimit', options.argumentChurnLimit, 2)
  const stallLimit = limitOf('noProgressLimit', options.noProgressLimit, 5)
  const keepRuns = options.runs ?? 32
  if (!Number.isInteger(keepRuns) || keepRuns < 1) {
    throw new RangeError(
      `createToolLoopGuard: runs must be an integer >= 1, got ${String(options.runs)}`,
    )
  }
  const batchWaitMs = options.batchWaitMs ?? 30_000
  if (!Number.isInteger(batchWaitMs) || batchWaitMs < 0) {
    throw new RangeError(
      `createToolLoopGuard: batchWaitMs must be an integer >= 0, got ${String(options.batchWaitMs)}`,
    )
  }
  const message = options.message ?? defaultMessage
  const runs = new Map<string, RunState>()

  const stateOf = (runId: string): RunState => {
    let state = runs.get(runId)
    if (state === undefined) {
      state = {
        seen: new Set(),
        streaks: new Map(),
        repeatedResults: 0,
        churned: new Map(),
        stalled: undefined,
        running: new Map(),
      }
      runs.set(runId, state)
      for (const oldest of runs.keys()) {
        if (runs.size <= keepRuns) break
        runs.delete(oldest)
      }
    }
    return state
  }

  const block = (detection: ToolLoopDetection, first: boolean) => {
    if (first) options.onDetect?.(detection)
    return { block: true as const, message: message(detection) }
  }

  return {
    kind: 'general',
    name: 'loopzero-tool-loop-guard',
    version: '1.0.0',
    register: (ctx) => {
      ctx.on('pre_tool_call', async (context: unknown) => {
        const call = (context ?? {}) as Partial<PreToolCallContext>
        if (typeof call.name !== 'string' || typeof call.runId !== 'string') return undefined
        const { name, runId } = call
        const state = stateOf(runId)
        const args = canonical(call.args ?? {})
        // The SDK starts the hooks of a batch's calls side by side, so what to wait on and this
        // call's own place among the running ones are both settled before the first await.
        const waitedOn = callsToWaitOn(state, name, args)
        const self = startRunning(state, name, args)
        if (waitedOn.length > 0) await waitFor(state, name, waitedOn)
        const verdict = decide(state, name, runId)
        if (verdict !== undefined) settleOne(state, name, self)
        return verdict
      })
      ctx.on('pre_llm_call', (context: unknown) => {
        // A new model step: every call of the last batch has finished or was vetoed after this
        // guard let it through. Forget the ones that never reported, so no later call waits on them.
        const step = (context ?? {}) as { runId?: unknown }
        if (typeof step.runId === 'string') settleAll(runs.get(step.runId))
        return undefined
      })
      ctx.on('post_tool_call', (context: unknown) => {
        const done = (context ?? {}) as Partial<PostToolCallContext>
        if (
          typeof done.name !== 'string' ||
          typeof done.runId !== 'string' ||
          done.result === undefined
        )
          return undefined
        const state = stateOf(done.runId)
        const args = canonical(done.args ?? {})
        record(state, done.name, args, done.result)
        finishRunning(state, done.name, args)
        return undefined
      })
    },
  }

  function decide(state: RunState, name: string, runId: string) {
    if (state.stalled !== undefined) return block(state.stalled, false)
    if (stallLimit !== undefined && state.repeatedResults >= stallLimit) {
      state.stalled = { kind: 'no_progress', tool: name, calls: state.repeatedResults, runId }
      return block(state.stalled, true)
    }
    const churned = state.churned.get(name)
    if (churned !== undefined) return block(churned, false)
    const streak = state.streaks.get(name)
    if (
      churnLimit !== undefined &&
      streak !== undefined &&
      streak.failures >= churnLimit &&
      streak.argumentSets.size >= 2
    ) {
      const detection: ToolLoopDetection = {
        kind: 'argument_churn',
        tool: name,
        calls: streak.failures,
        distinctArguments: streak.argumentSets.size,
        runId,
      }
      state.churned.set(name, detection)
      return block(detection, true)
    }
    return undefined
  }

  function record(
    state: RunState,
    name: string,
    args: string,
    result: PostToolCallContext['result'],
  ): void {
    const fingerprint = `${name}\u0000${args}\u0000${String(result.exitCode)}\u0000${result.stdout}\u0000${result.stderr}`
    state.repeatedResults = state.seen.has(fingerprint) ? state.repeatedResults + 1 : 0
    state.seen.add(fingerprint)
    if (failed(result)) {
      const streak = state.streaks.get(name) ?? { failures: 0, argumentSets: new Set<string>() }
      streak.failures += 1
      streak.argumentSets.add(args)
      state.streaks.set(name, streak)
    } else {
      state.streaks.delete(name)
    }
  }

  /**
   * The calls of the same tool, still running in this batch, whose results decide whether this
   * call is part of a loop: all of them once as many are running as the churn limit (this call
   * would be the one past it), or the one that repeats this call's arguments.
   */
  function callsToWaitOn(state: RunState, name: string, args: string): RunningCall[] {
    const running = state.running.get(name) ?? []
    if (churnLimit !== undefined && running.length >= churnLimit) return [...running]
    return running.filter((other) => other.args === args)
  }

  async function waitFor(
    state: RunState,
    name: string,
    waitedOn: readonly RunningCall[],
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timeout')
      }, batchWaitMs)
    })
    const outcome = await Promise.race([
      Promise.all(waitedOn.map((other) => other.settled)).then(() => 'settled' as const),
      timedOut,
    ])
    clearTimeout(timer)
    // A call that has not reported by the bound was vetoed after this guard or is still running;
    // it no longer holds anyone back.
    if (outcome === 'timeout') for (const other of waitedOn) settleOne(state, name, other)
  }

  function startRunning(state: RunState, name: string, args: string): RunningCall {
    let settle = (): void => undefined
    const settled = new Promise<void>((resolve) => {
      settle = resolve
    })
    const call: RunningCall = { args, settled, settle }
    const running = state.running.get(name) ?? []
    running.push(call)
    state.running.set(name, running)
    return call
  }

  function finishRunning(state: RunState, name: string, args: string): void {
    const match = state.running.get(name)?.find((other) => other.args === args)
    if (match !== undefined) settleOne(state, name, match)
  }

  function settleOne(state: RunState, name: string, call: RunningCall): void {
    const running = state.running.get(name) ?? []
    const index = running.indexOf(call)
    if (index >= 0) running.splice(index, 1)
    if (running.length === 0) state.running.delete(name)
    call.settle()
  }

  function settleAll(state: RunState | undefined): void {
    if (state === undefined) return
    for (const running of state.running.values()) for (const call of running) call.settle()
    state.running.clear()
  }
}
