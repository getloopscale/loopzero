import { randomInt } from 'node:crypto'
import { appendFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  type AssistantProject,
  assistantProject,
  canRunAssistant,
} from '../support/assistant-project.js'
import { type LocalBotApi, startLocalBotApi } from '../support/local-bot-api.js'

/**
 * The project `--preset=assistant` generates, run as a process against a real model.
 *
 * Runs with ASSISTANT_LIVE=1, ASSISTANT_LIVE_MODEL (a `provider/model` id) and
 * ASSISTANT_LIVE_KEY_ENV (the NAME of the environment variable that holds that provider's key).
 * The workspace must be built and installed. The model is real; Telegram's servers are replaced by
 * a Bot API server on loopback, since the check has no Telegram account.
 */
const LIVE = process.env.ASSISTANT_LIVE === '1'
const MODEL = process.env.ASSISTANT_LIVE_MODEL ?? ''
const KEY_ENV = process.env.ASSISTANT_LIVE_KEY_ENV ?? ''

// A pronounceable made-up name plus digits: a model copies it verbatim, and no earlier run wrote it.
const madeUp = (): string => {
  const syllable = (): string => `${'bdfgklmnprstvz'[randomInt(14)]}${'aeiou'[randomInt(5)]}`
  const name = `${syllable()}${syllable()}${syllable()}${syllable()}`
  return `${name[0]?.toUpperCase()}${name.slice(1)}-${randomInt(1000, 10000)}`
}

const until = async (what: string, ready: () => boolean, deadlineMs: number): Promise<void> => {
  const end = Date.now() + deadlineMs
  while (!ready()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

describe.skipIf(!LIVE)('the generated assistant against a real model', () => {
  let project: AssistantProject | undefined
  let botApi: LocalBotApi | undefined
  afterEach(async () => {
    await botApi?.close()
    if (project !== undefined) rmSync(project.root, { recursive: true, force: true })
    project = undefined
    botApi = undefined
  })

  function onboarded(name: string): AssistantProject {
    expect(canRunAssistant, 'build the packages and install the workspace first').toBe(true)
    expect(MODEL, 'ASSISTANT_LIVE_MODEL').not.toBe('')
    expect(
      process.env[KEY_ENV] ?? '',
      `the variable ASSISTANT_LIVE_KEY_ENV names (${KEY_ENV})`,
    ).not.toBe('')
    const made = assistantProject(name)
    made.main(['onboard', '--yes', '--model', MODEL, '--key-from-env', KEY_ENV], {
      [KEY_ENV]: process.env[KEY_ENV],
    })
    made.env[`${name.toUpperCase()}_WEBCHAT_PORT`] = '0'
    return made
  }

  it(
    'answers in the web chat, reads a skill, and remembers a fact in a new conversation after a restart',
    { timeout: 300_000 },
    async () => {
      project = onboarded('ada')
      const boat = madeUp()
      const first = await project.start()
      try {
        const noted = await first.ask('tab-one', `Remember: my sailboat is named ${boat}`)
        expect(noted.status).toBe(200)
        expect(noted.text.trim()).not.toBe('')
        const skill = await first.ask(
          'tab-one',
          'Read your daily-briefing skill. Under how many lines must the briefing stay?',
        )
        expect(skill.text).toMatch(/12|twelve/i)
      } finally {
        expect(await first.stop()).toBe(0)
      }

      const second = await project.start()
      try {
        const recalled = await second.ask(
          'tab-two',
          'What is my sailboat named? Answer with just the name.',
        )
        expect(recalled.text).toContain(boat)
      } finally {
        expect(await second.stop()).toBe(0)
      }
    },
  )

  it(
    'answers its owner on the channel, ignores a stranger, and delivers a job the owner scheduled',
    { timeout: 420_000 },
    async () => {
      project = onboarded('ada')
      const token = '7000:local-bot-token'
      const owner = 4242
      const stranger = 9999
      botApi = await startLocalBotApi(token)
      appendFileSync(
        project.configPath,
        `ADA_TELEGRAM_BOT_TOKEN=${token}\nADA_TELEGRAM_OWNER=${String(owner)}\nADA_TELEGRAM_API_BASE=${botApi.url}\n`,
      )
      const api = botApi
      const toOwner = (): string[] =>
        api.sent.filter((message) => message.chatId === owner).map((message) => message.text)

      const running = await project.start()
      try {
        expect(running.output()).toContain('channels: telegram')

        const word = madeUp()
        api.push(stranger, `Repeat this word exactly: ${word}`)
        api.push(owner, 'What is seven times six? Answer with just the number.')
        await until(
          'the answer to the owner',
          () => toOwner().some((text) => text.includes('42')),
          120_000,
        )
        // The stranger's message came first and the model never saw it: its word is in no reply.
        expect(api.sent.some((message) => message.text.includes(word))).toBe(false)

        const marker = madeUp()
        const before = toOwner().length
        api.push(
          owner,
          `Schedule a job for this chat that runs every minute. Its prompt is: "Reply with exactly this text: ${marker}". Then confirm.`,
        )
        await until(
          'the stored job',
          () => {
            try {
              return readFileSync(
                join(project?.stateDir ?? '', 'schedules.json'),
                'utf-8',
              ).includes(marker)
            } catch {
              return false
            }
          },
          120_000,
        )
        await until('the confirmation', () => toOwner().length > before, 120_000)
        const confirmed = toOwner().length
        // The next message to the owner is the job's own answer, sent with nobody asking.
        await until(
          'the job to fire and deliver',
          () =>
            toOwner()
              .slice(confirmed)
              .some((text) => text.includes(marker)),
          150_000,
        )
      } finally {
        expect(await running.stop()).toBe(0)
      }
    },
  )
})
