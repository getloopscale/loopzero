import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { Agent } from 'loopzero-sdk'
import { startScriptedModelServer } from 'loopzero-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'

import {
  ConversationError,
  forkConversation,
  readConversation,
  transcriptFileOf,
  type TranscriptLocation,
} from '../../src/chat-commands/index.js'
import { withRecordTimes } from '../../src/chat-commands/transcript-times.js'

const roots: string[] = []
/** The SDK keeps created agents per id in the process, so every test names its own. */
let serial = 0
const id = (name: string): string => {
  serial += 1
  return `${name}-${String(serial)}`
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function place(): { readonly sessionDir: string; readonly cwd: string } {
  const root = mkdtempSync(join(tmpdir(), 'host-conversation-'))
  roots.push(root)
  const cwd = join(root, 'workspace')
  mkdirSync(cwd)
  return { sessionDir: join(root, 'sessions'), cwd }
}

/** Run `prompts` as turns of a real SDK agent at `location`, against a scripted model answering `answers`. */
async function talk(
  location: TranscriptLocation,
  prompts: readonly string[],
  answers: readonly string[],
) {
  const server = await startScriptedModelServer({ steps: answers.map((text) => ({ text })) })
  try {
    const agent = await Agent.create({
      agentId: location.agentId,
      apiKey: 'local',
      model: server.model,
      local: { cwd: location.cwd, sessionDir: location.sessionDir },
    })
    try {
      for (const prompt of prompts) await (await agent.send(prompt)).wait()
    } finally {
      await agent.dispose()
    }
    return server.requests
  } finally {
    await server.close()
  }
}

describe('readConversation', () => {
  it('reads the user and assistant messages a real agent wrote, oldest first', async () => {
    const at = { ...place(), agentId: id('reader-g0') }
    await talk(at, ['the codeword is QUOKKA', 'thanks'], ['noted', 'welcome'])

    const messages = await readConversation(at)

    expect(messages.map((message) => [message.role, message.text])).toEqual([
      ['user', 'the codeword is QUOKKA'],
      ['assistant', 'noted'],
      ['user', 'thanks'],
      ['assistant', 'welcome'],
    ])
  })

  it('reads the exchange a still-open agent just answered once its writes are waited for', async () => {
    const at = { ...place(), agentId: id('open-g0') }
    const server = await startScriptedModelServer({ steps: [{ text: 'noted' }] })
    const agent = await Agent.create({
      agentId: at.agentId,
      apiKey: 'local',
      model: server.model,
      local: { cwd: at.cwd, sessionDir: at.sessionDir },
    })
    try {
      await (await agent.send('remember HERON')).wait()

      const messages = await readConversation(at, { waitForWrites: true })

      expect(messages.map((message) => message.text)).toEqual(['remember HERON', 'noted'])
    } finally {
      await agent.dispose()
      await server.close()
    }
  })

  it('gives each message the time its record was written by a real agent', async () => {
    const at = { ...place(), agentId: id('timed-g0') }
    const before = Date.now()
    await talk(at, ['first', 'second'], ['one', 'two'])
    const after = Date.now()

    const messages = await readConversation(at)

    expect(messages).toHaveLength(4)
    for (const message of messages) {
      const time = Date.parse(message.timestamp ?? '')
      expect(time).toBeGreaterThanOrEqual(before)
      expect(time).toBeLessThanOrEqual(after)
    }
    const times = messages.map((message) => message.timestamp ?? '')
    expect([...times].sort((a, b) => a.localeCompare(b))).toEqual(times)
  })

  it('reads records that carry no time as messages without one, never inventing a time', async () => {
    const at = { ...place(), agentId: id('untimed-g0') }
    await talk(at, ['hello'], ['hi'])
    const file = transcriptFileOf(at)
    const stripped = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const { timestamp: _dropped, ...record } = JSON.parse(line) as Record<string, unknown>
        return JSON.stringify(record)
      })
    writeFileSync(file, `${stripped.join('\n')}\n`)

    const messages = await readConversation(at)

    expect(messages.map((message) => message.text)).toEqual(['hello', 'hi'])
    expect(messages.every((message) => message.timestamp === undefined)).toBe(true)
  })

  it('gives no message a time when the records do not line up with the messages read', async () => {
    const at = { ...place(), agentId: id('unlined-g0') }
    await talk(at, ['hello'], ['hi'])

    const messages = await withRecordTimes(
      [{ role: 'assistant', text: 'hi' }],
      transcriptFileOf(at),
    )

    expect(messages).toEqual([{ role: 'assistant', text: 'hi' }])
  })

  it('reads a session that was never written as no message', async () => {
    await expect(readConversation({ ...place(), agentId: id('never-g0') })).resolves.toEqual([])
  })

  it('refuses a transcript that exists and holds no record, rather than reading it as empty', async () => {
    const at = { ...place(), agentId: id('broken-g0') }
    const file = transcriptFileOf(at)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, 'not a record\n')

    await expect(readConversation(at)).rejects.toMatchObject({
      name: 'ConversationError',
      code: 'transcript_unreadable',
    })
  })
})

describe('forkConversation', () => {
  it('starts the fork with the original history and leaves the original transcript as it was', async () => {
    const shared = place()
    const original = { ...shared, agentId: id('chat-g0') }
    const fork = { ...shared, agentId: id('chat-g1') }
    await talk(original, ['the codeword is QUOKKA'], ['noted'])
    const before = readFileSync(transcriptFileOf(original), 'utf8')

    const forked = await forkConversation(original, fork)
    const requests = await talk(fork, ['what is the codeword?'], ['QUOKKA'])

    expect(forked.messages).toBe(2)
    const sentToModel = requests.at(-1)!.messages.map((message) => JSON.stringify(message.content))
    expect(sentToModel.some((content) => content.includes('the codeword is QUOKKA'))).toBe(true)
    expect(readFileSync(transcriptFileOf(original), 'utf8')).toBe(before)
    expect((await readConversation(fork)).map((message) => message.text)).toEqual([
      'the codeword is QUOKKA',
      'noted',
      'what is the codeword?',
      'QUOKKA',
    ])
  })

  it('copies into another session directory, as a fork into a private temp directory does', async () => {
    const original = { ...place(), agentId: id('chat-g0') }
    const elsewhere = { ...place(), agentId: id('chat-g1') }
    await talk(original, ['hello'], ['hi'])

    await forkConversation(original, elsewhere)

    expect((await readConversation(elsewhere)).map((message) => message.text)).toEqual([
      'hello',
      'hi',
    ])
  })

  it('refuses a conversation with no message yet', async () => {
    const shared = place()

    await expect(
      forkConversation(
        { ...shared, agentId: id('empty-g0') },
        { ...shared, agentId: id('empty-g1') },
      ),
    ).rejects.toMatchObject({
      name: 'ConversationError',
      code: 'no_history',
    })
  })

  it('never writes over a target that already has a transcript', async () => {
    const shared = place()
    const original = { ...shared, agentId: id('a-g0') }
    const taken = { ...shared, agentId: id('a-g1') }
    await talk(original, ['one'], ['two'])
    await talk(taken, ['three'], ['four'])

    const refusal = await forkConversation(original, taken).catch((error: unknown) => error)

    expect(refusal).toBeInstanceOf(ConversationError)
    expect(refusal).toMatchObject({ code: 'target_exists' })
    expect((await readConversation(taken)).map((message) => message.text)).toEqual([
      'three',
      'four',
    ])
  })

  it('writes the fork with mode 0600', async () => {
    const shared = place()
    const original = { ...shared, agentId: id('m-g0') }
    await talk(original, ['x'], ['y'])

    const { file } = await forkConversation(original, { ...shared, agentId: id('m-g1') })

    expect(statSync(file).mode & 0o077).toBe(0)
  })
})
