import { type CommandDefinition, defineCommand } from 'loopzero-agents/commands'
import type { MessageEvent } from 'loopzero-gateway'

/** What the owner's read-only commands show. Every member is read when the command runs, so the answer is the instance as it is now. */
export interface OwnerInspection {
  /** Whether the message comes from an owner in a direct message. */
  readonly isOwner: (event: MessageEvent) => boolean
  /** The skills offered to the session of this message. */
  readonly skills: (event: MessageEvent) => Promise<readonly { readonly name: string; readonly description: string }[]>
  /** The plugins installed in the plugin workspace, by name. */
  readonly plugins: () => readonly string[]
  /** The MCP servers the instance is configured with, by name. */
  readonly mcpServers: () => readonly string[]
  /** The names of the settings that are set. Names only: a value never reaches a chat. */
  readonly settings: () => readonly string[]
}

/** What a sender who is not an owner, or an owner outside a direct message, is told. */
export const OWNER_ONLY_REPLY = 'Only an owner can ask for that, in a direct message.'

/** What `/reasoning` answers to anything but `on` or `off`. */
export const REASONING_USAGE_REPLY = 'Usage: /reasoning on|off (whether this chat shows the model reasoning while a turn runs)'

/** The commands of this module as `/help` lists them. */
export const OWNER_COMMAND_DESCRIPTIONS = [
  { name: 'skills', usage: '/skills', description: 'the skills this chat can use (owner only)' },
  { name: 'plugins', usage: '/plugins', description: 'the plugins installed (owner only)' },
  { name: 'mcp', usage: '/mcp', description: 'the MCP servers configured (owner only)' },
  { name: 'config', usage: '/config', description: 'the names of the settings that are set (owner only)' },
  { name: 'reasoning', usage: '/reasoning on|off', description: 'show or hide the model reasoning in this chat' },
] as const

/** Whether each chat shows the model's reasoning, where `/reasoning` changed it; kept for the life of the process. */
export interface ReasoningSwitch {
  /** `undefined` while the chat never used `/reasoning`: the display settings decide. */
  readonly shown: (event: MessageEvent) => boolean | undefined
  readonly set: (event: MessageEvent, on: boolean) => void
}

export function createReasoningSwitch(): ReasoningSwitch {
  const chosen = new Map<string, boolean>()
  const keyOf = (event: MessageEvent): string => `${event.platform}:${event.channel.id}`
  return { shown: (event) => chosen.get(keyOf(event)), set: (event, on) => void chosen.set(keyOf(event), on) }
}

const listed = (title: string, lines: readonly string[], none: string): string =>
  lines.length === 0 ? none : [`${title} (${String(lines.length)}):`, ...lines.map((line) => `- ${line}`)].join('\n')

/**
 * `/skills`, `/plugins`, `/mcp` and `/config` (OC-105): answered from what the process knows, with
 * no model turn, to an owner in a direct message and to no one else. `/reasoning` is anyone's: it
 * changes only what their own chat shows.
 */
export function ownerCommands<Ctx extends { readonly event: MessageEvent }>(
  say: (ctx: Ctx, text: string) => Promise<void>,
  inspect: OwnerInspection | undefined,
  reasoning: ReasoningSwitch | undefined,
): CommandDefinition<Ctx>[] {
  const forOwner =
    (answer: (event: MessageEvent) => string | Promise<string>) =>
    async (_arg: string, ctx: Ctx): Promise<void> =>
      say(ctx, inspect?.isOwner(ctx.event) === true ? await answer(ctx.event) : OWNER_ONLY_REPLY)
  const describe = (name: string): string => OWNER_COMMAND_DESCRIPTIONS.find((entry) => entry.name === name)?.description ?? ''
  const definitions: CommandDefinition<Ctx>[] = []
  if (inspect !== undefined) {
    definitions.push(
      defineCommand<Ctx>({
        name: 'skills',
        description: describe('skills'),
        arg: 'none',
        run: forOwner(async (event) =>
          listed(
            'Skills',
            (await inspect.skills(event)).map((skill) => `${skill.name}: ${skill.description}`),
            'No skill is offered to this chat.',
          ),
        ),
      }),
      defineCommand<Ctx>({
        name: 'plugins',
        description: describe('plugins'),
        arg: 'none',
        run: forOwner(() => listed('Plugins', inspect.plugins(), 'No plugin is installed (loopclaw plugins install <dir>).')),
      }),
      defineCommand<Ctx>({
        name: 'mcp',
        description: describe('mcp'),
        arg: 'none',
        run: forOwner(() => listed('MCP servers', inspect.mcpServers(), 'No MCP server is configured (LOOPCLAW_EXTERNAL_TOOLS).')),
      }),
      defineCommand<Ctx>({
        name: 'config',
        description: describe('config'),
        arg: 'none',
        run: forOwner(() => listed('Settings that are set, by name', inspect.settings(), 'No setting is set.')),
      }),
    )
  }
  if (reasoning !== undefined) {
    definitions.push(
      defineCommand<Ctx>({
        name: 'reasoning',
        description: describe('reasoning'),
        arg: 'optional',
        run: async (arg, ctx) => {
          const choice = arg.trim().toLowerCase()
          if (choice !== 'on' && choice !== 'off') return say(ctx, REASONING_USAGE_REPLY)
          reasoning.set(ctx.event, choice === 'on')
          return say(ctx, choice === 'on' ? 'This chat now shows the model reasoning.' : 'This chat no longer shows the model reasoning.')
        },
      }),
    )
  }
  return definitions
}
