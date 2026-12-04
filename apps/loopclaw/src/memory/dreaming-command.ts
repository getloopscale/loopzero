import { type CommandDefinition, defineCommand } from 'loopzero-agents/commands'
import { answerDreamingCommand, type Dreaming } from 'loopzero-agents/dreaming'
import type { MessageEvent } from 'loopzero-gateway'

/** `/dreaming` as `/help` lists it. */
export const DREAMING_COMMAND_DESCRIPTION = {
  name: 'dreaming',
  usage: '/dreaming status|on|off|run|preview|undo|diary',
  description: 'background memory consolidation: its state, and (owner only) switch, run, preview, undo, diary',
} as const

/**
 * `/dreaming` (OC-153): `status` and `help` for anyone, the rest for an owner in a direct message,
 * answered from the instance's dreaming with no model turn of the chat (a `run` makes its own call).
 */
export function dreamingCommand<Ctx extends { readonly event: MessageEvent }>(
  say: (ctx: Ctx, text: string) => Promise<void>,
  dreaming: Dreaming,
  isOwner: (event: MessageEvent) => boolean,
): CommandDefinition<Ctx> {
  return defineCommand<Ctx>({
    name: DREAMING_COMMAND_DESCRIPTION.name,
    description: DREAMING_COMMAND_DESCRIPTION.description,
    arg: 'optional',
    run: async (arg, ctx) => say(ctx, await answerDreamingCommand(dreaming, arg, isOwner(ctx.event))),
  })
}
