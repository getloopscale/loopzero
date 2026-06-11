/**
 * SDK Adapter — bridges @getloopscale/loopzero-agents decorators → @getloopscale/loopzero-sdk runtime.
 *
 * Per rule sdk-runtime.md (INQUEBRÁVEL): @getloopscale/loopzero-sdk is the ONLY agent runtime.
 * This adapter replaces llm-runner.ts (which called OpenRouter API directly).
 *
 * Flow: @Agent decorator → compileAgent() → createSdkAgentStream() → SDK Agent.create() → Run.stream()
 */
import type { CompiledTool } from './agent-compiler.js'
import type { StreamEvent } from './agent-sse-handler.js'
import { translateSdkEvent, type SdkMessage } from './event-translator.js'
import type { AgentWalkResult } from './walk-agent-metadata.js'

/**
 * Creates an agent stream factory using @getloopscale/loopzero-sdk as the runtime.
 *
 * Returns a function that, given a message + sessionId, yields LoopZero
 * AgentStreamEvent via the SDK's Agent.create() + Run.stream() pipeline.
 */
export function createSdkAgentStream(
  agentWalk: AgentWalkResult,
  compiledTools: CompiledTool[],
  apiKey: string,
  envModel?: string,
) {
  const model = envModel ?? agentWalk.agentConfig.model ?? 'openai/gpt-4o-mini'

  return (message: string, _sessionId: string): AsyncIterable<StreamEvent> => ({
    async *[Symbol.asyncIterator]() {
      const runId = `run-${Date.now()}`
      const t0 = Date.now()

      // Dynamic import — @getloopscale/loopzero-sdk is optional peer dep
      let Agent: {
        create: (
          opts: Record<string, unknown>,
        ) => Promise<{
          send: (msg: string) => Promise<{ stream: () => AsyncGenerator<SdkMessage> }>
          dispose: () => Promise<void>
        }>
      }
      let defineTool: (spec: {
        name: string
        description: string
        inputSchema: unknown
        handler: (input: unknown) => string | Promise<string>
      }) => unknown

      try {
        const sdk = await import('@getloopscale/loopzero-sdk')
        Agent = sdk.Agent as typeof Agent
        defineTool = sdk.defineTool as typeof defineTool
      } catch {
        yield {
          type: 'error',
          code: 'SDK_NOT_INSTALLED',
          message: 'Install @getloopscale/loopzero-sdk: pnpm add @getloopscale/loopzero-sdk',
          retryable: false,
        }
        return
      }

      // Convert compiled tools → SDK defineTool format
      const sdkTools = compiledTools.map((t) =>
        defineTool({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          handler: t.handler,
        }),
      )

      try {
        // Create SDK agent
        const agent = await Agent.create({
          apiKey,
          model: { id: model },
          tools: sdkTools,
          systemPrompt: agentWalk.agentConfig.systemPrompt,
        })

        // Send message + stream response
        const run = await agent.send(message)

        for await (const sdkEvent of run.stream()) {
          const translated = translateSdkEvent(sdkEvent, runId)
          for (const event of translated) {
            yield event
          }
        }

        // Emit done if SDK didn't emit status:done
        yield {
          type: 'done',
          result: '',
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          durationMs: Date.now() - t0,
          cost: 0,
        }

        await agent.dispose()
      } catch (err) {
        yield {
          type: 'error',
          code: 'SDK_ERROR',
          message: err instanceof Error ? err.message : 'SDK agent error',
          retryable: false,
        }
      }
    },
  })
}
