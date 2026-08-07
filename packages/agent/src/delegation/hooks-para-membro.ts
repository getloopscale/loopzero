import { createToolHooksPlugin } from '@getloopscale/loopzero-agents'
import type { HookHandlers, ToolHooksPlugin } from '@getloopscale/loopzero-agents'

export function hooksParaMembro(handlers: HookHandlers): ToolHooksPlugin | undefined {
  const preToolCall = handlers.pre_tool_call
  if (preToolCall === undefined) return undefined

  return createToolHooksPlugin({
    beforeToolCall: async (ctx) =>
      await preToolCall({
        ...ctx,
        agentId: 'squad-member',
        runId: '',
      }),
  })
}
