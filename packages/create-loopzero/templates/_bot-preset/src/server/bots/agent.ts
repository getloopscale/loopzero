import { AgentBuilder, defineAgentSource } from 'loopzero-agents'
import { createWebFetchTool } from 'loopzero-agents/tools'
import { createReadableContentExtractor } from 'loopzero-sdk-tools/web-fetch-readable'
import { Provider } from 'loopzero-sdk'
import { type AgentTurnResult, runAgentTurn } from 'loopzero/server/agent'
import { z } from 'zod'

import { APPROVAL_WAIT_MS, requestsOf } from './approvals.js'
import { memoriesOf } from './memory.js'
import { markOrigin, type Origin } from './origin.js'
import { type Bot, exampleOf, findBotBySession, readTeam, type Team } from './team.js'
import { askTeammateTool, publishPostTool, rememberTool } from './tools.js'

/** The name the agent is served under: `server/agents/bot.ts` is `/api/agents/bot`. */
const AGENT = 'bot'

/** Reads a page as Markdown. An address on your own network is refused. */
const readPageTool = createWebFetchTool({
  contentExtractor: createReadableContentExtractor(),
  defaultExtractMode: 'markdown',
})

/** The bots answering right now because a routine or a teammate asked, by handle. */
const working = new Set<string>()
export const isWorking = (handle: string): boolean => working.has(handle)

/** What a bot is told before every turn. The Profile tab, the rules and the memory all land here. */
export function instructionsFor(bot: Bot, team: Team, memories: readonly string[]): string {
  const { name, role, voice, instructions } = bot.profile
  const others = team.bots.filter((one) => one.handle !== bot.handle && one.profile.enabled)
  const example = exampleOf(bot).flatMap((one) =>
    one.from === 'work' ? [] : [`${one.from === 'person' ? 'Owner' : name}: ${one.text}`],
  )
  const sections: [string, string][] = [
    ['Your job', role],
    ['How you sound', voice],
    ['Instructions', instructions],
    ['Rules of the whole team', team.rules],
    ['What you remember', memories.map((one) => `- ${one}`).join('\n')],
    [
      'Your teammates',
      others.map((one) => `- ${one.profile.name}: ${one.profile.role}`).join('\n'),
    ],
    ['The conversation opened with this exchange', example.join('\n\n')],
  ]
  return [
    `You are ${name}, a bot on a small team that works for one person, the owner. Answer in the owner's language. Never say you did something a tool did not do.`,
    ...sections
      .filter(([, body]) => body.trim() !== '')
      .map(([title, body]) => `## ${title}\n${body}`),
  ].join('\n\n')
}

async function definitionFor(bot: Bot) {
  const team = await readTeam()
  const memories = (await memoriesOf(bot.handle)).map((one) => one.text)
  const others = team.bots.filter((one) => one.handle !== bot.handle && one.profile.enabled)

  let agent = AgentBuilder.create()
    .input(z.object({ message: z.string() }))
    .model(process.env.LLM_MODEL ?? 'openrouter/openai/gpt-4o-mini')
    // Every provider the SDK knows, such as a ChatGPT plan you signed in to.
    .plugins(Provider.builtins())
    .system(instructionsFor(bot, team, memories))
    // A page tells the bot what to read next, so a turn needs a ceiling.
    .maxIterations(12)
    .tool(rememberTool(bot.handle))
    .tool(readPageTool)
    .tool(publishPostTool)
  if (others.length > 0) {
    agent = agent.tool(
      askTeammateTool(
        others.map((one) => one.profile.name),
        (name, question) => askTeammate(bot, name, question),
      ),
    )
  }
  if (!team.autopilot) {
    agent = agent.approval('publish_post', {
      question: 'Publish this post?',
      timeout: APPROVAL_WAIT_MS,
      onTimeout: 'abort',
    })
  }
  return agent.build()
}

/**
 * One agent serves the whole team. The conversation says which bot answers, and the bot is read
 * when the turn starts, so a bot created or edited on screen works on its next message.
 */
export const botAgent = defineAgentSource(async ({ sessionId }) => {
  const bot = sessionId === undefined ? undefined : await findBotBySession(sessionId)
  if (bot === undefined) throw new Error('This conversation does not belong to a bot of the team.')
  if (!bot.profile.enabled) throw new Error(`${bot.profile.name} is turned off.`)
  return await definitionFor(bot)
})

/** Run one turn of `bot` that the owner did not start, in the bot's own conversation. */
export async function runBot(
  bot: Bot,
  origin: Origin,
  message: string,
  signal?: AbortSignal,
): Promise<AgentTurnResult> {
  const { name } = bot.profile
  if (!bot.profile.enabled) return { status: 'error', error: `${name} is turned off.` }
  if (working.has(bot.handle)) return { status: 'error', error: `${name} is busy.` }
  // A new turn drops the request the last one left, so this one gives way to the owner's answer.
  if ((await requestsOf(bot.sessionId)).length > 0) {
    return { status: 'error', error: `${name} is waiting for the owner's approval.` }
  }
  working.add(bot.handle)
  try {
    return await runAgentTurn({
      agent: botAgent,
      agentName: AGENT,
      sessionId: bot.sessionId,
      message: markOrigin(origin, message),
      ...(signal === undefined ? {} : { signal }),
    })
  } finally {
    working.delete(bot.handle)
  }
}

async function askTeammate(from: Bot, name: string, question: string): Promise<string> {
  // Two bots asking each other would wait forever.
  if (working.has(from.handle)) {
    return 'You are answering someone else right now, so answer with what you know.'
  }
  const asked = (await readTeam()).bots.find(
    (one) => one.profile.name.toLowerCase() === name.trim().toLowerCase(),
  )
  if (asked === undefined || asked.handle === from.handle) {
    return `There is no teammate called ${name}.`
  }
  const answer = await runBot(asked, { kind: 'bot', name: from.profile.name }, question)
  if (answer.status === 'error') return `${name} could not answer: ${answer.error}`
  if (answer.status === 'waiting') return `${name} is waiting for the owner's approval.`
  return answer.text
}
