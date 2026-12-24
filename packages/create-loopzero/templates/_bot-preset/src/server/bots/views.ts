import type { BotRow, BotView, ChatEntry, PendingRequest, TeamView } from '../../shared/bots.js'
import { appModel, isWorking } from './agent.js'
import { appsOf, appToolOf } from './apps.js'
import { requestsOf } from './approvals.js'
import { inputOf, readRows, toEntries } from './conversation.js'
import { memoriesOf } from './memory.js'
import { routinesOf } from './routines.js'
import { type Bot, exampleOf, readTeam } from './team.js'
import { telegramOf } from './telegram.js'

/** What arrived without the owner asking and was not seen: a routine's report, a teammate's question. */
function unreadIn(entries: readonly ChatEntry[], readAt: string): number {
  return entries.filter(
    (one) =>
      (one.from === 'teammate' || (one.from === 'bot' && one.routine !== undefined)) &&
      one.at !== undefined &&
      one.at > readAt,
  ).length
}

async function rowOf(bot: Bot): Promise<BotRow> {
  const entries = toEntries(readRows(bot.sessionId))
  const last = [...exampleOf(bot), ...entries]
    .flatMap((one) => (one.from === 'work' ? [] : [one]))
    .at(-1)
  const waiting = (await requestsOf(bot.sessionId)).length > 0
  const busy = isWorking(bot.handle) ? 'working' : 'idle'
  return {
    handle: bot.handle,
    profile: bot.profile,
    ...(bot.madeFrom === undefined ? {} : { madeFrom: bot.madeFrom }),
    state: waiting ? 'waiting' : busy,
    ...(last === undefined ? {} : { lastMessage: last.text }),
    ...(last?.at === undefined ? {} : { lastMessageAt: last.at }),
    unread: unreadIn(entries, bot.readAt),
  }
}

export async function teamView(): Promise<TeamView> {
  const team = await readTeam()
  return {
    bots: await Promise.all(team.bots.map(rowOf)),
    rules: team.rules,
    autopilot: team.autopilot,
    model: appModel(),
  }
}

function previewOf(toolName: string, input: Record<string, unknown>) {
  const { title, body } = input
  if (typeof title === 'string' && typeof body === 'string') {
    return { subject: title, preview: body }
  }
  const json = JSON.stringify(input, null, 2)
  return {
    subject: appToolOf(toolName)?.tool ?? toolName,
    preview: ['```json', json, '```'].join('\n'),
  }
}

export async function botView(bot: Bot): Promise<BotView> {
  const rows = readRows(bot.sessionId)
  const examples = exampleOf(bot)
  const telegram = await telegramOf(bot.handle)
  const requests: PendingRequest[] = (await requestsOf(bot.sessionId)).map((one) => ({
    id: one.approvalId,
    question: one.question ?? `Allow ${one.toolName}?`,
    ...previewOf(one.toolName, inputOf(rows, one.toolUseId)),
  }))
  return {
    handle: bot.handle,
    sessionId: bot.sessionId,
    examples: examples.length,
    entries: [...examples, ...toEntries(rows)],
    requests,
    routines: await routinesOf(bot.handle),
    memories: await memoriesOf(bot.handle),
    apps: await appsOf(bot.handle),
    browser: bot.browser ?? false,
    ...(telegram === undefined ? {} : { telegram }),
  }
}
