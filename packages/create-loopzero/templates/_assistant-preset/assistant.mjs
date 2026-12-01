// The assistant: one agent per conversation, reachable from a web chat and, when configured,
// from Telegram. Memory, skills and the scheduler are the same for both.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import {
  agentRunPort,
  assistantSkills,
  createJobStore,
  createScheduler,
  createScheduleTools,
} from 'loopzero-agents/tools'
import { createAgentHandler, gatewayDeliverPort } from 'loopzero-gateway-agent'
import { createChannelAssistant } from 'loopzero-host/channel-assistant'
import { createWebChat } from 'loopzero-host/web-chat'
import { fromSdkMessage } from 'loopzero-presenter'
import { Agent, SkillReadTool } from 'loopzero-sdk'
import { discoverSkills } from 'loopzero-sdk/skills'

import { APP, DEFAULT_MODEL, DEFAULT_WEBCHAT_PORT, KEYS } from './app.mjs'

const INSTRUCTIONS = [
  `You are ${APP}, a personal assistant for one person, the owner.`,
  'Answer briefly and plainly. When the owner tells you something about themselves, their plans or their preferences, it is worth remembering.',
  'You are offered skills by name: read one with skill_read before doing what it covers.',
].join(' ')

const set = (value) => value !== undefined && value.trim() !== ''

/** Memory on a LoopMem server, when one is configured. Needs `npm install loopzero-memory-loopmem`. */
async function loopmemPlugins(env) {
  if (!set(env[KEYS.loopmemUrl])) return []
  let loopmemMemory
  try {
    ;({ loopmemMemory } = await import('loopzero-memory-loopmem'))
  } catch (cause) {
    throw new Error(
      `${KEYS.loopmemUrl} is set, which needs the package loopzero-memory-loopmem: npm install loopzero-memory-loopmem`,
      { cause },
    )
  }
  const apiKey = env[KEYS.loopmemKey]
  return [
    loopmemMemory({
      baseUrl: env[KEYS.loopmemUrl].trim(),
      ...(set(apiKey) ? { apiKey: apiKey.trim() } : {}),
    }),
  ]
}

/**
 * Build the assistant from the environment. Nothing listens until `start()`.
 *
 * @param {{ env: NodeJS.ProcessEnv, stateDir: string, skillsDir: string, write?: (line: string) => void }} input
 */
export async function createAssistant({
  env,
  stateDir,
  skillsDir,
  write = (line) => console.log(line),
}) {
  for (const key of [KEYS.modelKey, KEYS.webchatToken]) {
    if (!set(env[key])) throw new Error(`${key} is not set. Run: node main.mjs onboard`)
  }
  const shell = env[KEYS.shell]?.trim() === 'on'
  const telegramToken = env[KEYS.telegramToken]?.trim() ?? ''
  const telegramOwner = env[KEYS.telegramOwner]?.trim() ?? ''
  if (telegramToken !== '' && telegramOwner === '') {
    throw new Error(
      `${KEYS.telegramToken} is set, which needs ${KEYS.telegramOwner}: your numeric Telegram user id`,
    )
  }
  const secrets = [
    env[KEYS.modelKey],
    env[KEYS.webchatToken],
    telegramToken,
    env[KEYS.loopmemKey],
  ].filter(set)
  const workspace = join(stateDir, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const plugins = await loopmemPlugins(env)

  // Skills: the folders under ./skills, then the ready-made ones. A ready-made skill drives a
  // command-line program, so without the shell only the ones that need no program are offered.
  // A folder skill wins over a ready-made one of the same name.
  const inFolders = new Set((await discoverSkills(skillsDir)).map((skill) => skill.name))
  const inline = assistantSkills().filter(
    (skill) => !inFolders.has(skill.name) && (shell || (skill.requiresBins ?? []).length === 0),
  )
  const readable = async () => [...(await discoverSkills(skillsDir)), ...inline]

  /** The options of every agent: the same model, memory and skills wherever the owner writes from. */
  const agentOptions = (tools = []) => ({
    model: set(env[KEYS.model]) ? env[KEYS.model].trim() : DEFAULT_MODEL,
    apiKey: env[KEYS.modelKey].trim(),
    systemPrompt: INSTRUCTIONS,
    local: { cwd: workspace },
    // One memory for the owner. The reviewer reads each finished turn and saves what is worth keeping.
    memory: {
      enabled: true,
      directory: join(stateDir, 'memory'),
      userId: 'owner',
      review: { after: 'turn' },
    },
    skills: { bundledDirs: [skillsDir], inline },
    tools: [SkillReadTool.create(readable), ...tools],
    ...(shell ? {} : { withheldBuiltinTools: ['shell'] }),
    ...(plugins.length === 0 ? {} : { plugins }),
  })

  // The scheduler: a job is a prompt and a time. When it fires, a fresh agent answers the prompt
  // and the answer is sent to the chat the job names.
  let assistant
  const scheduler = createScheduler({
    store: createJobStore(join(stateDir, 'schedules.json')),
    run: agentRunPort(async (work) => {
      const agent = await Agent.create(agentOptions())
      try {
        return await work(agent)
      } finally {
        await agent.dispose()
      }
    }),
    deliver: gatewayDeliverPort(
      () => [...(assistant?.started.values() ?? [])].map((entry) => entry.adapter),
      { secrets },
    ),
    write,
  })
  // A job's answer needs a chat to land in, so the tools exist only with a channel.
  const scheduleTools =
    telegramToken === '' ? [] : createScheduleTools({ scheduler, platforms: ['telegram'] })

  const webAgents = new Map()
  const webchat = createWebChat({
    token: env[KEYS.webchatToken].trim(),
    title: APP,
    onError: (error) => write(`webchat: ${error instanceof Error ? error.message : String(error)}`),
    async *reply(message, chatId, signal) {
      const id = `webchat-${chatId}`
      if (!webAgents.has(id)) webAgents.set(id, Agent.getOrCreate(id, agentOptions(scheduleTools)))
      const run = await (await webAgents.get(id)).send(message, { signal })
      for await (const sdkMessage of run.stream()) {
        for (const event of fromSdkMessage(sdkMessage)) if (event.type === 'text') yield event.text
      }
      const outcome = await run.wait()
      if (outcome.status === 'error')
        throw new Error(`the turn ended with ${outcome.error?.code ?? 'an error'}`)
    },
  })
  let listener

  const { TelegramAdapter } = telegramToken === '' ? {} : await import('loopzero-gateway-telegram')
  // Set only for a Bot API server you host yourself; unset, the adapter talks to api.telegram.org.
  const telegramApi = set(env[KEYS.telegramApiBase])
    ? { apiBase: env[KEYS.telegramApiBase].trim() }
    : {}
  assistant = createChannelAssistant({
    channels:
      telegramToken === ''
        ? []
        : [
            {
              platform: 'telegram',
              build: () => new TelegramAdapter({ token: telegramToken, ...telegramApi }),
            },
          ],
    sessions: { agent: ({ agentId }) => Agent.getOrCreate(agentId, agentOptions(scheduleTools)) },
    // Only the owner may talk to the assistant on a channel. Telegram tells us who the sender is.
    access: {
      dm: 'allowlist',
      owners: new Set(telegramOwner === '' ? [] : [`telegram:${telegramOwner}`]),
      isAuthenticated: (platform) => platform === 'telegram',
    },
    replyHandler: ({ agentFor, secrets: masked }) =>
      createAgentHandler({
        agentFor,
        secrets: masked,
        // The model is told where the message came from, so "remind me every morning" has a chat to land in.
        prompt: (event) =>
          `${event.text}\n\n(Sent from the ${event.platform} chat ${event.channel.id}. Use that platform and chat id when a job you schedule should answer here.)`,
      }),
    services: [
      { name: 'scheduler', start: () => scheduler.start(), stop: () => scheduler.stop() },
      {
        name: 'webchat',
        start: async () => {
          const port = Number(
            set(env[KEYS.webchatPort]) ? env[KEYS.webchatPort] : DEFAULT_WEBCHAT_PORT,
          )
          listener = await webchat.listen(port)
          write(`web chat: http://127.0.0.1:${listener.port}/`)
        },
        stop: async () => {
          await listener?.close()
          await Promise.allSettled(
            [...webAgents.values()].map(async (agent) => (await agent).dispose()),
          )
        },
      },
    ],
    secrets,
    write,
    // SIGINT and SIGTERM stop the services, the channel and the agents, then exit 0.
    signals: process,
    exit: (code) => process.exit(code),
  })

  return {
    start: () => assistant.start(),
    close: () => assistant.close(),
    /** The port the web chat answers on, once started. */
    get webchatPort() {
      return listener?.port
    },
    channels: telegramToken === '' ? [] : ['telegram'],
  }
}
