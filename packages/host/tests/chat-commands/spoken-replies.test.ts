import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  openSpokenReplies,
  parseTtsCommand,
  SpokenRepliesError,
  TTS_USAGE,
} from '../../src/chat-commands/index.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o700)
    rmSync(root, { recursive: true, force: true })
  }
})

function fileIn(): string {
  const root = mkdtempSync(join(tmpdir(), 'host-spoken-replies-'))
  roots.push(root)
  return join(root, 'tts.json')
}

describe('openSpokenReplies', () => {
  it('speaks only the answers to voice notes until told otherwise', () => {
    const spoken = openSpokenReplies()

    expect(spoken.modeFor('telegram:42')).toEqual({ mode: 'inbound', source: 'initial' })
    expect(spoken.speaks('telegram:42', { inboundAudio: true })).toBe(true)
    expect(spoken.speaks('telegram:42', { inboundAudio: false })).toBe(false)
  })

  it('speaks every answer once the default is always, and none once it is off', async () => {
    const spoken = openSpokenReplies()

    await spoken.setDefault('always')
    const always = [spoken.speaks('telegram:42', { inboundAudio: false })]
    await spoken.setDefault('off')
    const off = [
      spoken.speaks('telegram:42', { inboundAudio: false }),
      spoken.speaks('telegram:42', { inboundAudio: true }),
    ]

    expect(always).toEqual([true])
    expect(off).toEqual([false, false])
    expect(spoken.modeFor('telegram:42')).toEqual({ mode: 'off', source: 'default' })
  })

  it("lets one chat's override win over the default, and leaves the other chats alone", async () => {
    const spoken = openSpokenReplies()

    await spoken.setChat('telegram:42', 'on')

    expect(spoken.modeFor('telegram:42')).toEqual({ mode: 'always', source: 'chat' })
    expect(spoken.speaks('telegram:42', { inboundAudio: false })).toBe(true)
    expect(spoken.speaks('telegram:43', { inboundAudio: false })).toBe(false)
  })

  it('drops a chat override when the chat goes back to the default', async () => {
    const spoken = openSpokenReplies()
    await spoken.setChat('telegram:42', 'off')

    const changed = await spoken.setChat('telegram:42', undefined)

    expect(changed).toBe(true)
    expect(spoken.modeFor('telegram:42')).toEqual({ mode: 'inbound', source: 'initial' })
  })

  it('starts from the initial mode it is given', () => {
    expect(openSpokenReplies({ initial: 'off' }).modeFor('slack:C1')).toEqual({
      mode: 'off',
      source: 'initial',
    })
  })

  it('keeps the default and the chat overrides across a reopen of its file, written owner-only', async () => {
    const file = fileIn()
    const spoken = openSpokenReplies({ file })

    await spoken.setDefault('always')
    await spoken.setChat('telegram:42', 'off')
    const reopened = openSpokenReplies({ file })

    expect(reopened.modeFor('telegram:42')).toEqual({ mode: 'off', source: 'chat' })
    expect(reopened.modeFor('telegram:43')).toEqual({ mode: 'always', source: 'default' })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 2,
      mode: 'always',
      chats: { 'telegram:42': 'off' },
    })
  })

  it('starts the preferences at a 1500 character limit with summaries on, no provider and no persona', () => {
    expect(openSpokenReplies().preferences()).toEqual({ limit: 1500, summarize: true })
  })

  it('keeps the limit, the summary switch, the provider and the persona across a reopen', async () => {
    const file = fileIn()
    const spoken = openSpokenReplies({ file })

    await spoken.setPreferences({
      limit: 800,
      summarize: false,
      provider: 'openrouter',
      persona: 'narrator',
    })
    const reopened = openSpokenReplies({ file })

    expect(reopened.preferences()).toEqual({
      limit: 800,
      summarize: false,
      provider: 'openrouter',
      persona: 'narrator',
    })
  })

  it('drops a provider or persona choice when given undefined, keeping the rest', async () => {
    const spoken = openSpokenReplies()
    await spoken.setPreferences({ limit: 900, provider: 'openai', persona: 'narrator' })

    await spoken.setPreferences({ provider: undefined })
    await spoken.setPreferences({ persona: undefined })

    expect(spoken.preferences()).toEqual({ limit: 900, summarize: true })
  })

  it("refuses a limit outside 100 to 4096 characters with OpenClaw's message, changing nothing", async () => {
    const spoken = openSpokenReplies()

    await expect(spoken.setPreferences({ limit: 99 })).rejects.toMatchObject({
      code: 'invalid_limit',
      message: 'Limit must be between 100 and 4096 characters.',
    })
    await expect(spoken.setPreferences({ limit: 4097 })).rejects.toBeInstanceOf(SpokenRepliesError)
    expect(spoken.preferences().limit).toBe(1500)
  })

  it('reads a version 1 file with the default preferences and writes it back as version 2', async () => {
    const file = fileIn()
    writeFileSync(file, '{"version":1,"mode":"off","chats":{"telegram:42":"on"}}')
    const spoken = openSpokenReplies({ file })

    expect(spoken.modeFor('telegram:42')).toEqual({ mode: 'always', source: 'chat' })
    expect(spoken.preferences()).toEqual({ limit: 1500, summarize: true })
    await spoken.setPreferences({ limit: 300 })

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 2,
      mode: 'off',
      chats: { 'telegram:42': 'on' },
      limit: 300,
    })
  })

  it.each([
    '{"version":2,"chats":{},"limit":50}',
    '{"version":2,"chats":{},"summarize":"yes"}',
    '{"version":2,"chats":{},"provider":""}',
    '{"version":1,"chats":{},"limit":500}',
  ])('refuses the preferences of %s as not its own file', (body) => {
    const file = fileIn()
    writeFileSync(file, body)

    expect(() => openSpokenReplies({ file })).toThrow(/not a spoken replies file/)
  })

  it('refuses a file that is not its own and leaves it as it was', () => {
    const file = fileIn()
    writeFileSync(file, '{"version":1,"mode":"loud"}')

    const opening = (): unknown => openSpokenReplies({ file })

    expect(opening).toThrow(SpokenRepliesError)
    expect(opening).toThrow(/not a spoken replies file/)
    expect(readFileSync(file, 'utf8')).toBe('{"version":1,"mode":"loud"}')
  })

  it('refuses a file that is not JSON with the malformed code', () => {
    const file = fileIn()
    writeFileSync(file, 'not json')

    let thrown: unknown
    try {
      openSpokenReplies({ file })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(SpokenRepliesError)
    expect((thrown as SpokenRepliesError).code).toBe('malformed')
  })

  it('changes nothing in memory when the file cannot be written', async () => {
    const file = fileIn()
    const spoken = openSpokenReplies({ file })
    chmodSync(join(file, '..'), 0o500)

    await expect(spoken.setDefault('always')).rejects.toThrow()

    expect(spoken.modeFor('telegram:42')).toEqual({ mode: 'inbound', source: 'initial' })
  })
})

describe('parseTtsCommand', () => {
  it('reads a bare command and status as the status', () => {
    expect(parseTtsCommand('')).toEqual({ kind: 'status' })
    expect(parseTtsCommand('STATUS')).toEqual({ kind: 'status' })
  })

  it('reads on, off and inbound as the default mode', () => {
    expect(parseTtsCommand('on')).toEqual({ kind: 'default', mode: 'always' })
    expect(parseTtsCommand('off')).toEqual({ kind: 'default', mode: 'off' })
    expect(parseTtsCommand('inbound')).toEqual({ kind: 'default', mode: 'inbound' })
  })

  it('reads the chat override, with default dropping it', () => {
    expect(parseTtsCommand('chat on')).toEqual({ kind: 'chat', override: 'on' })
    expect(parseTtsCommand('chat OFF')).toEqual({ kind: 'chat', override: 'off' })
    expect(parseTtsCommand('chat default')).toEqual({ kind: 'chat', override: undefined })
  })

  it('reads audio with its text kept as written, latest and help', () => {
    expect(parseTtsCommand('audio  Hello there,\nfriend ')).toEqual({
      kind: 'audio',
      text: 'Hello there,\nfriend',
    })
    expect(parseTtsCommand('latest')).toEqual({ kind: 'latest' })
    expect(parseTtsCommand('help')).toEqual({ kind: 'help' })
  })

  it('reads limit, summary, provider and persona with and without a value', () => {
    expect(parseTtsCommand('limit')).toEqual({ kind: 'limit' })
    expect(parseTtsCommand('limit 2000')).toEqual({ kind: 'limit', limit: 2000 })
    expect(parseTtsCommand('summary')).toEqual({ kind: 'summary' })
    expect(parseTtsCommand('summary off')).toEqual({ kind: 'summary', summarize: false })
    expect(parseTtsCommand('provider')).toEqual({ kind: 'provider' })
    expect(parseTtsCommand('provider OpenAI')).toEqual({
      kind: 'provider',
      choice: { provider: 'openai' },
    })
    expect(parseTtsCommand('provider auto')).toEqual({
      kind: 'provider',
      choice: { provider: undefined },
    })
    expect(parseTtsCommand('persona')).toEqual({ kind: 'persona' })
    expect(parseTtsCommand('persona narrator')).toEqual({
      kind: 'persona',
      choice: { persona: 'narrator' },
    })
    expect(parseTtsCommand('persona off')).toEqual({
      kind: 'persona',
      choice: { persona: undefined },
    })
  })

  it.each(['limit 99', 'limit 5000', 'limit many'])('refuses %j with the limit range', (arg) => {
    expect(() => parseTtsCommand(arg)).toThrow('Limit must be between 100 and 4096 characters.')
  })

  it.each(['loud', 'chat', 'chat maybe', 'audio', 'on now', 'summary maybe', 'persona a b'])(
    'answers %j with the usage',
    (arg) => {
      let thrown: unknown
      try {
        parseTtsCommand(arg)
      } catch (error) {
        thrown = error
      }

      expect(thrown).toBeInstanceOf(SpokenRepliesError)
      expect((thrown as SpokenRepliesError).code).toBe('usage')
      expect((thrown as Error).message).toBe(TTS_USAGE)
    },
  )
})
