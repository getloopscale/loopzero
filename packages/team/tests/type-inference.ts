// Never run: the root `tsc --noEmit` (`pnpm typecheck:only`) checks this file, and each
// `@ts-expect-error` fails the check when the line below it compiles. It pins what `defineTeam`
// infers: a gate's bot must be in the cast, and an outcome must fit its gate's schema.
import { z } from 'zod'

import {
  type BotSpec,
  createInMemoryTeamStore,
  createTeamRuntime,
  defineTeam,
} from '../src/index.js'

const bot = <const Handle extends string>(handle: Handle): BotSpec<Handle> => ({
  handle,
  name: handle,
  role: 'A bot',
  instructions: 'Decide.',
})
const subject = { kind: 'video', id: 'v1' }

export async function typeInference(): Promise<unknown[]> {
  const team = defineTeam({
    bots: [bot('writer'), bot('director')],
    gates: {
      publish: {
        question: 'Publish?',
        outcome: z.object({ approved: z.boolean() }),
        autopilot: { by: 'auto', outcome: { approved: true } },
      },
      review: {
        question: 'Lock it?',
        outcome: z.enum(['approve', 'revise']),
        autopilot: { by: 'bot', bot: 'director' },
      },
    },
  })

  defineTeam({
    bots: [bot('writer')],
    // @ts-expect-error a bot outside the cast
    gates: { g: { question: 'q', outcome: z.string(), autopilot: { by: 'bot', bot: 'ghost' } } },
  })
  defineTeam({
    bots: [bot('writer')],
    gates: {
      g: {
        question: 'q',
        outcome: z.object({ approved: z.boolean() }),
        // @ts-expect-error an automatic outcome of the wrong shape
        autopilot: { by: 'auto', outcome: { approved: 'yes' } },
      },
    },
  })

  const runtime = createTeamRuntime({
    team,
    store: createInMemoryTeamStore(),
    ask: () => Promise.resolve(''),
    autopilot: () => Promise.resolve(true),
  })
  const decision = await runtime.decide('publish', { scope: 's', subject })
  if (decision.status === 'decided') {
    const approved: boolean = decision.outcome.approved
    const by: 'auto' | 'bot:writer' | 'bot:director' | `owner:${string}` = decision.by
    return [approved, by]
  }
  // @ts-expect-error a gate the team does not declare
  await runtime.decide('ghost', { scope: 's', subject })
  await runtime.decide('review', { scope: 's', subject, policy: { by: 'auto', outcome: 'revise' } })
  // @ts-expect-error an outcome outside the gate's enum
  await runtime.decide('review', { scope: 's', subject, policy: { by: 'auto', outcome: 'ship' } })
  return []
}
