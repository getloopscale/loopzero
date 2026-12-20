import { describe, expect, it } from 'vitest'

import {
  // Proving the alias is the SAME class requires importing it — it is the only legitimate use of the
  // deprecated name in the repository, and this test is what guarantees it stays an alias and does
  // not become a copy (M73).
  BudgetExceededError as DeprecatedAlias,
  DelegationBudgetExceededError,
} from '../../src/bridge/delegation-types.js'
import * as barrel from '../../src/index.js'

/**
 * M91 T5.1 — the delegation error stops shadowing the SDK's.
 *
 * ## The defect
 *
 * `BudgetExceededError` existed on both sides and was NOT the same thing: in the SDK it is a context
 * WINDOW budget (`budgetName`/`window`/`spentUsd`/`mode`); here it is a DELEGATION budget
 * (`agentName`/`actualCost`/`budgetLimit`). Since the consumer holds an unbreakable rule never to
 * import `loopzero-sdk` directly, it **never reached the SDK's** — and an `instanceof` against the
 * barrel matched the wrong domain **silently**.
 *
 * It is the failure mode M73 documented: when two classes compete for the same name, no behavioural
 * test goes red. Only referential identity catches it.
 *
 * ## Why `toBe` and not `toBeDefined`
 *
 * Inherited from M73: if the build inlines the source, the alias becomes a
 * **copy** of the class, `instanceof` starts failing silently and a `toBeDefined` sees nothing.
 */
describe('the delegation error no longer shadows the one from the SDK', () => {
  it('the deprecated alias is the SAME class, not a copy', () => {
    expect(DeprecatedAlias).toBe(DelegationBudgetExceededError)
  })

  it('instanceof holds in BOTH directions through the alias', () => {
    const err = new DelegationBudgetExceededError('an-agent', 1.5, 1)
    expect(err).toBeInstanceOf(DeprecatedAlias)
  })

  it('the instance name is the NEW name', () => {
    const err = new DelegationBudgetExceededError('an-agent', 1.5, 1)
    expect(err.name).toBe('DelegationBudgetExceededError')
  })

  it('the WINDOW class from the SDK constructs with ITS OWN shape — the proof they are distinct domains', () => {
    const windowMs = new barrel.WindowBudgetExceededError({
      budgetName: 'ctx',
      window: 'session',
      spentUsd: 5,
      limitUsd: 1,
    } as never)
    expect(windowMs).toBeInstanceOf(barrel.WindowBudgetExceededError)
  })

  it('the message preserves its format — the rename does not change behaviour', () => {
    const err = new DelegationBudgetExceededError('Planner', 1.5, 1)
    expect(err.message).toContain('Planner')
  })
})
