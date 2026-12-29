/** What a stored version of an agent holds, and how its instructions are put together for a run. */
import { composeInstructions } from 'loopzero-agents/config'
import { z } from 'zod'

const scalar = z.union([z.string(), z.number(), z.boolean()])

const condition = z.strictObject({
  /** A key of the run's context. */
  key: z.string().min(1),
  /** The value, or the values, the key has to have. `null` also matches a key that is absent. */
  is: z.union([scalar, z.null(), z.array(scalar).min(1)]),
})

const instructionBlock = z.strictObject({
  name: z.string().min(1),
  content: z.string().min(1),
  /** The block is left out unless every condition holds. */
  when: z.array(condition).optional(),
  /** Blocks with the lowest priority are cut first when the instructions are too long. Default 0. */
  priority: z.number().optional(),
})

export const agentConfigSchema = z.strictObject({
  /** The part of the instructions every run gets. */
  instructions: z.string().min(1),
  /** More instructions, each under its own conditions, in the order they are read. */
  blocks: z.array(instructionBlock).optional(),
  /** One of the store's `models`. Absent: the model of the base agent. */
  model: z.string().min(1).optional(),
  /** Names of the base agent's tools this one has. Absent: all of them. */
  tools: z.array(z.string()).optional(),
  maxIterations: z.int().positive().optional(),
  /** What the app keeps with the version, such as a display name or a picture. A run never reads it. */
  details: z.record(z.string(), z.json()).optional(),
})

/** The editable part of an agent. It names tools and never defines one: code stays in the app. */
export type AgentConfig = z.infer<typeof agentConfigSchema>
export type InstructionBlock = z.infer<typeof instructionBlock>
export type InstructionCondition = z.infer<typeof condition>

/** What the conditions of a block are checked against. */
export type AgentRunContext = Readonly<Record<string, unknown>>

function holds({ key, is }: InstructionCondition, context: AgentRunContext): boolean {
  const value = Object.hasOwn(context, key) ? (context[key] ?? null) : null
  return Array.isArray(is) ? is.some((accepted) => accepted === value) : is === value
}

/** The system prompt of one run: what the code fixes, then the stored instructions and the blocks that apply. */
export function systemPromptFor(
  config: AgentConfig,
  options: {
    readonly fixed?: string
    readonly context: AgentRunContext
    readonly maxChars: number
    readonly onWarn: (message: string) => void
  },
): string {
  const base = [options.fixed, config.instructions].filter((text) => text).join('\n\n')
  const blocks = (config.blocks ?? []).filter(({ when = [] }) =>
    when.every((one) => holds(one, options.context)),
  )
  return composeInstructions(base, blocks, options).text
}
