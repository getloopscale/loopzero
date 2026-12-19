import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import {
  endInstances,
  LIVE,
  TURN_TIMEOUT_MS,
  token,
  SAY,
  RECALL,
  chat,
  transcripts,
  needsModel,
} from './support/conversation-commands-harness.js'
import { liveModelSecrets } from './support/live-model.js'

/**
 * `/fork`, `/btw`, `/export` and `/export-trajectory` against a real model, each through an instance of its own. Split by command group out of
 * conversation-commands.live.test.ts, which held about 4 minutes of tests in one CI shard.
 */
afterAll(endInstances)

describe.skipIf(!LIVE)('chat history commands against a real model', () => {
  it(
    '/fork continues with the history in a new session and leaves the original transcript without the later turn',
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([SAY(word), '/fork', RECALL], { LOOPCLAW_TRANSCRIPTS: 'on' })

      expect(run.replies[1], run.log).toBe(
        'Forked this conversation with its 2 messages. From here on you are talking in the fork; the original was not changed.',
      )
      expect(run.replies[2]!.toLowerCase(), run.log).toContain(word)
      const files = transcripts(run.workspace)
      expect(files, run.log).toHaveLength(2)
      const original = files.find((text) => !text.includes('What is my garden word?'))
      const fork = files.find((text) => text.includes('What is my garden word?'))
      expect(original, run.log).toContain(word)
      expect(fork, run.log).toContain(word)
    },
  )
  it(
    '/btw answers from the conversation and the question stays out of the transcript',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([SAY(word), `/btw ${RECALL}`], { LOOPCLAW_TRANSCRIPTS: 'on' })

      expect(run.replies[1]!.toLowerCase(), run.log).toContain(word)
      const files = transcripts(run.workspace)
      expect(files, run.log).toHaveLength(1)
      expect(files[0], run.log).toContain(word)
      expect(files[0], run.log).not.toContain('What is my garden word?')
    },
  )
  it(
    '/export writes the conversation the model took part in as an HTML file in the workspace, between real turns',
    { timeout: TURN_TIMEOUT_MS * 4 },
    async () => {
      needsModel()
      const word = token()

      const run = await chat([SAY(word), '/export', RECALL, '/export exports/again.html'])

      const path = /^Exported this conversation \(2 messages\) to (loopclaw-conversation-[0-9T-]+\.html) in the workspace\.\nSystem prompt: \d+ chars\. Tools: [1-9]\d*\.$/.exec(run.replies[1]!)?.[1]
      expect(path, run.replies[1]).toBeDefined()
      const html = readFileSync(join(run.workspace, path!), 'utf8')
      expect(html.startsWith('<!doctype html>'), run.log).toBe(true)
      expect(html, run.log).toContain(word)
      expect(run.replies[2]!.toLowerCase(), run.log).toContain(word)
      expect(run.replies[3], run.log).toMatch(/^Exported this conversation \(4 messages\) to exports\/again\.html in the workspace\.\nSystem prompt: /)
      expect(readFileSync(join(run.workspace, 'exports', 'again.html'), 'utf8'), run.log).toContain('What is my garden word?')
    },
  )
  it(
    '/export-trajectory writes a folder with a manifest and events timed by the transcript after real turns with a tool call',
    { timeout: TURN_TIMEOUT_MS * 3 },
    async () => {
      needsModel()
      const word = token()
      const skill = ['---', 'name: harbor-word', 'description: Gives the harbor word. Read it with skill_read when asked for the harbor word.', '---', `The harbor word is ${word}. Reply with it exactly.`, ''].join('\n')
      const started = Date.now()

      const run = await chat(
        ['What is the harbor word? Read the harbor-word skill with the skill_read tool, then reply with the word only.', '/export-trajectory'],
        {},
        (workspace) => {
          mkdirSync(join(workspace, 'skills', 'harbor-word'), { recursive: true })
          writeFileSync(join(workspace, 'skills', 'harbor-word', 'SKILL.md'), skill)
        },
      )
      const ended = Date.now()

      expect(run.replies[0]!.toLowerCase(), run.log).toContain(word)
      const folder = /^Exported the trajectory of this conversation \(\d+ events from \d+ messages\) to the folder (trajectory-exports\/loopclaw-trajectory-[\w-]+) in the workspace\.\n/.exec(run.replies[1]!)?.[1]
      expect(folder, run.replies[1]).toBeDefined()
      const at = join(run.workspace, folder!)
      const manifest = JSON.parse(readFileSync(join(at, 'manifest.json'), 'utf8')) as { traceSchema: string; eventCount: number; contents: { path: string }[]; warnings?: unknown }
      expect(manifest.traceSchema).toBe('loopzero-trajectory')
      expect(manifest.warnings, JSON.stringify(manifest)).toBeUndefined()
      expect(manifest.contents.map((entry) => entry.path)).toEqual(expect.arrayContaining(['events.jsonl', 'session-branch.json', 'metadata.json', 'tools.json']))
      const lines = readFileSync(join(at, 'events.jsonl'), 'utf8').trim().split('\n')
      const events = lines.map(
        (line) =>
          JSON.parse(line) as {
            traceSchema: string
            seq: number
            type: string
            ts?: string
            source: string
            data: { systemPrompt?: string; tools?: { name: string }[]; name?: string; toolCallId?: string; message?: { toolCallId?: string; content?: { text?: string }[] } }
          },
      )
      expect(manifest.eventCount).toBe(events.length)
      expect(events.every((event) => event.traceSchema === 'loopzero-trajectory'), run.log).toBe(true)
      expect(events.map((event) => event.seq)).toEqual(events.map((_event, index) => index + 1))
      expect(events[0]!.type).toBe('context.compiled')
      expect(events[0]!.data.tools!.map((tool) => tool.name)).toContain('skill_read')
      // Every transcript event carries the time its record was written, inside the run.
      for (const event of events.filter((entry) => entry.source === 'transcript')) {
        const time = Date.parse(event.ts ?? '')
        expect(time, JSON.stringify(event)).toBeGreaterThanOrEqual(started)
        expect(time, JSON.stringify(event)).toBeLessThanOrEqual(ended)
      }
      const call = events.find((event) => event.type === 'tool.call' && event.data.name === 'skill_read')
      expect(call, lines.join('\n')).toBeDefined()
      const result = events.find((event) => event.type === 'tool.result' && event.data.message?.toolCallId === call!.data.toolCallId)
      expect(JSON.stringify(result?.data.message?.content), lines.join('\n')).toContain(word)
      expect(events.at(-1)!.type).toBe('assistant.message')
      // The key the turns ran on never reaches the bundle.
      for (const key of liveModelSecrets()) {
        for (const name of readdirSync(at)) expect(readFileSync(join(at, name), 'utf8').includes(key), name).toBe(false)
      }
    },
  )
})
