import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { afterAll, describe, expect, it } from 'vitest'

import {
  endInstances,
  roots,
  LIVE,
  TURN_TIMEOUT_MS,
  ERROR_SENTENCE,
  REFUSAL,
  SPEECH_OFF,
  token,
  SAY,
  RECALL,
  chat,
  needsModel,
} from './support/conversation-commands-harness.js'
import { skipKeyCheck, skipOnSubscription } from './support/live-model.js'

/**
 * `/tts`, `/allowlist` and `/fast` against a real model, each through an instance of its own. Split by command group out of
 * conversation-commands.live.test.ts, which held about 4 minutes of tests in one CI shard.
 */
afterAll(endInstances)

const FAST_MODEL_SKIP =
  process.env.LOOPCLAW_LIVE_FAST_MODEL === undefined &&
  skipOnSubscription(
    'conversation-settings-commands.live.test.ts (/fast on a real fast model)',
    'LOOPCLAW_LIVE_FAST_MODEL, a second model the ChatGPT login serves, since its default is an OpenRouter-style id',
  )
const PRIORITY_TIER_SKIP = skipOnSubscription(
  'conversation-settings-commands.live.test.ts (/fast priority tier)',
  'a provider with a priority tier (openrouter, openai, google, gemini or anthropic), which openai-chatgpt is not',
)
const SPEECH_KEY_SKIP = skipKeyCheck(
  'conversation-settings-commands.live.test.ts (/tts with a persona)',
  'it speaks over an OpenRouter audio model',
  process.env,
  ['OPENROUTER_API_KEY'],
)

describe.skipIf(!LIVE)('per-chat settings commands against a real model', () => {
  it(
    '/tts sets spoken replies for this chat and for every chat between real turns, kept in the state directory',
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([
        SAY(word),
        '/tts chat on',
        '/tts',
        '/tts off',
        RECALL,
        '/allowlist add telegram:live-guest',
        '@as:live-guest:/tts on',
      ])

      // No speech credential is set here, so every command says so and the answers stay text.
      expect(run.replies[1], run.log).toBe(`In this chat every answer is spoken.\n${SPEECH_OFF}`)
      expect(run.replies[2], run.log).toContain(
        'Spoken replies here: every answer is spoken (set for this chat).',
      )
      expect(run.replies[3], run.log).toBe(
        `Spoken replies for every chat without its own setting: every answer is text.\n${SPEECH_OFF}`,
      )
      expect(run.replies[4]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[5], run.log).toBe('Allowed telegram:live-guest in direct messages.')
      expect(run.replies[6], run.log).toBe('Only an owner can ask for that, in a direct message.')
      expect(
        JSON.parse(readFileSync(join(run.workspace, '..', 'state', 'tts.json'), 'utf8')),
        run.log,
      ).toEqual({
        version: 2,
        mode: 'off',
        chats: { 'telegram:telegram-channel-live-owner': 'on' },
      })
    },
  )
  it.skipIf(SPEECH_KEY_SKIP)(
    '/tts with a persona and a limit speaks a summary made by the real model as real OpenRouter audio',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      if (!process.env.OPENROUTER_API_KEY)
        throw new Error('this check speaks over OpenRouter: it needs OPENROUTER_API_KEY')
      const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-tts-'))
      roots.push(root)
      const carried = join(root, 'carried.json')
      const long =
        'The harbor opens at dawn, the boats leave at six, the market fills by seven, and the tide turns at noon. '
          .repeat(6)
          .trim()

      const run = await chat(
        [
          '/tts provider',
          '/tts persona narrator',
          '/tts limit 120',
          `/tts audio ${long}`,
          '/tts status',
        ],
        {
          LOOPCLAW_TTS_OPENROUTER: 'on',
          LOOPCLAW_TTS_PERSONAS: JSON.stringify({
            narrator: {
              label: 'Narrator',
              provider: 'openrouter',
              providers: { openrouter: { voice: 'af_heart' } },
            },
          }),
          LOOPCLAW_LIVE_ATTACHMENTS_FILE: carried,
        },
      )

      expect(run.replies[0], run.log).toContain('- openrouter: set up')
      expect(run.replies[1], run.log).toBe('Speech persona: narrator.')
      expect(run.replies[2], run.log).toBe('Spoken text limit: 120 characters.')
      expect(run.replies[3], run.log).toBe('AI-generated voice')
      expect(run.replies[4], run.log).toMatch(
        /Last spoken reply: sent at \S+ by openrouter, summarized\.$/,
      )
      const audio = (
        JSON.parse(readFileSync(carried, 'utf8')) as {
          kind: string
          mediaType: string
          bytes: number
        }[][]
      ).flat()
      expect(audio, run.log).toEqual([
        expect.objectContaining({ kind: 'audio', mediaType: 'audio/mpeg' }),
      ])
      expect(audio[0]!.bytes, run.log).toBeGreaterThan(1000)
    },
  )
  it(
    '/allowlist add lets a guest talk to the model, and remove refuses them again',
    { timeout: TURN_TIMEOUT_MS * 5 },
    async () => {
      needsModel()
      const guest = 'live-guest'
      const hello = '@as:live-guest:Say hello in one short sentence.'

      const run = await chat([
        hello,
        `/allowlist add telegram:${guest}`,
        hello,
        `/allowlist remove telegram:${guest}`,
        hello,
      ])

      expect(run.replies[0], run.log).toBe(REFUSAL)
      expect(run.replies[1], run.log).toBe(`Allowed telegram:${guest} in direct messages.`)
      expect(run.replies[2], run.log).not.toBe(REFUSAL)
      expect(run.replies[2], run.log).not.toBe(ERROR_SENTENCE)
      expect(run.replies[2]!.trim(), run.log).not.toBe('')
      expect(run.replies[3], run.log).toBe(`Removed telegram:${guest} from direct messages.`)
      expect(run.replies[4], run.log).toBe(REFUSAL)
    },
  )
  it(
    '/allowlist add without a platform allows the sender on the current channel in direct messages only, and a group entry lets them talk in a group',
    { timeout: TURN_TIMEOUT_MS * 5 },
    async () => {
      needsModel()
      const guest = 'live-guest'
      const hello = 'Say hello in one short sentence.'

      const run = await chat(
        [
          `/allowlist add ${guest}`,
          `@as:${guest}:${hello}`,
          `@group-quiet:${guest}:${hello}`,
          `/allowlist add group ${guest}`,
          `@group:${guest}:${hello}`,
          '/allowlist all',
        ],
        { LOOPCLAW_GROUP_ACTIVATION: 'always' },
      )

      expect(run.replies[0], run.log).toBe(`Allowed telegram:${guest} in direct messages.`)
      expect(run.replies[1], run.log).not.toBe(REFUSAL)
      expect(run.replies[1], run.log).not.toBe(ERROR_SENTENCE)
      expect(run.replies[1]!.trim(), run.log).not.toBe('')
      // A direct-message entry does not reach a group: the policy drops the message without a word.
      expect(run.replies[2], run.log).toBe('(no reply)')
      expect(run.replies[3], run.log).toBe(`Allowed telegram:${guest} in groups.`)
      expect(run.replies[4], run.log).not.toBe(ERROR_SENTENCE)
      expect(run.replies[4]!.trim(), run.log).not.toBe('')
      expect(run.replies[5], run.log).toBe(
        `Allowlist for telegram\nDM policy: allowlist\nGroup activation: always\nDirect messages: telegram:${guest}\nGroups: telegram:${guest}`,
      )
      expect(
        JSON.parse(readFileSync(join(run.workspace, '..', 'state', 'allowlist.json'), 'utf8')),
        run.log,
      ).toEqual({
        version: 3,
        dm: [],
        group: [],
        accounts: { default: { dm: [`telegram:${guest}`], group: [`telegram:${guest}`] } },
      })
    },
  )
  it(
    '/fast sends the turns to the fast model while on and back to the primary once off',
    { timeout: TURN_TIMEOUT_MS * 6 },
    async () => {
      needsModel()
      const provider = process.env.LOOPCLAW_MODEL!.split('/')[0]!
      // A fast model the provider does not have: a turn can only fail if it really went to that model.
      const missing = `${provider}/loopclaw-no-such-model-${token()}`
      const question = 'What is two plus two? Answer with the number only.'

      const run = await chat([question, '/fast', question, '/fast off', question], {
        LOOPCLAW_FAST_MODEL: missing,
      })

      expect(run.replies[0], run.log).toContain('4')
      expect(run.replies[1], run.log).toBe(fastOnText(missing))
      expect(run.replies[2], run.log).toBe(ERROR_SENTENCE)
      expect(run.replies[3], run.log).toBe(fastOffText(process.env.LOOPCLAW_MODEL!))
      expect(run.replies[4], run.log).toContain('4')
    },
  )
  it.skipIf(FAST_MODEL_SKIP)(
    '/fast answers on a real fast model of the same provider',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      const provider = process.env.LOOPCLAW_MODEL!.split('/')[0]!
      const fast = process.env.LOOPCLAW_LIVE_FAST_MODEL ?? `${provider}/openai/gpt-4o-mini`

      const run = await chat(['/fast on', 'What is two plus two? Answer with the number only.'], {
        LOOPCLAW_FAST_MODEL: fast,
      })

      expect(run.replies[0], run.log).toBe(fastOnText(fast))
      expect(run.replies[1], run.log).toContain('4')
    },
  )
  it.skipIf(PRIORITY_TIER_SKIP)(
    "/fast with no fast model asks the provider's priority tier on the chat's own model, and the turn answers",
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      if (!hasPriorityTier())
        throw new Error(
          `${process.env.LOOPCLAW_MODEL!} has no priority tier; run this on openrouter, openai, google, gemini or anthropic`,
        )
      const question = 'What is two plus two? Answer with the number only.'

      const run = await chat(['/fast on', question, '/fast status', '/fast off', question])

      expect(run.replies[0], run.log).toBe(
        'Fast mode is on for this chat: its requests ask the provider for the priority tier.',
      )
      expect(run.replies[1], run.log).toContain('4')
      expect(run.replies[2], run.log).toBe('Fast mode is on for this chat.')
      expect(run.replies[3], run.log).toBe('Fast mode is off for this chat.')
      expect(run.replies[4], run.log).toContain('4')
    },
  )
})

/** Whether the provider of LOOPCLAW_MODEL has the priority tier `/fast` asks for (`src/agent/fast-model.ts`). */
function hasPriorityTier(): boolean {
  return ['openai', 'openrouter', 'gemini', 'google', 'anthropic'].includes(
    process.env.LOOPCLAW_MODEL!.split('/')[0]!,
  )
}

/** What `/fast on` answers with a fast model set: the tier rides along where the provider has one. */
function fastOnText(fast: string): string {
  return hasPriorityTier()
    ? `Fast mode is on for this chat: it runs on ${fast} and asks the provider for the priority tier.`
    : `This chat now runs on the fast model, ${fast}.`
}

function fastOffText(primary: string): string {
  return hasPriorityTier()
    ? `Fast mode is off for this chat: it is back on ${primary}.`
    : `This chat is back on ${primary}.`
}
