import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

import type { MessageEvent } from 'loopzero-gateway'
import { afterAll, describe, expect, it } from 'vitest'

import { chatSessions } from '../../src/sessions/chat-sessions.js'
import { messageEvent } from '../fakes.js'

/**
 * OC-46 against a real ChatGPT plan: after `loopclaw login openai` signed in by device code, an
 * owner's chat turn on `LOOPCLAW_MODEL=openai-chatgpt/<model>` answers with no API key in the
 * environment. The login is read from `LOOPZERO_AUTH_HOME`, the directory that holds the
 * `auth.json` `loopclaw login` wrote (`<home>/.loopzero` for a login run with that home).
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_CHATGPT=1 and LOOPZERO_AUTH_HOME. The model is
 * `LOOPCLAW_LIVE_CHATGPT_MODEL`, `gpt-5.6-luna` by default.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_CHATGPT === '1'
const AUTH_HOME = (process.env.LOOPZERO_AUTH_HOME ?? '').trim()
const MODEL = (process.env.LOOPCLAW_LIVE_CHATGPT_MODEL ?? 'gpt-5.6-luna').trim()

describe.skipIf(!LIVE || AUTH_HOME === '')(
  'a chat turn on a ChatGPT plan, signed in by loopclaw login',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-chatgpt-'))
    afterAll(() => rmSync(root, { recursive: true, force: true }))

    it('answers an owner with no API key set', { timeout: 180_000 }, async () => {
      const word = `lc${randomBytes(3).toString('hex')}`
      const chat = chatSessions({
        env: {
          HOME: join(root, 'home'),
          LOOPZERO_AUTH_HOME: AUTH_HOME,
          LOOPCLAW_MODEL: `openai-chatgpt/${MODEL}`,
          LOOPCLAW_WORKSPACE: mkdtempSync(join(root, 'ws-')),
          LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
          LOOPCLAW_OWNERS: 'telegram:900',
        },
        write: (line) => process.stderr.write(line),
      })
      const event = {
        ...messageEvent('telegram', 'hi', '900'),
        channel: { type: 'dm', id: '900' },
      } as MessageEvent
      let answer = ''
      await chat.withAgent(event, async (lease) => {
        const outcome = await (
          await lease.agent.send(`Reply with only this code and nothing else: ${word}`)
        ).wait()
        answer = String(outcome.result ?? '')
        expect(outcome.status, JSON.stringify(outcome.error ?? null)).toBe('finished')
        lease.release()
      })
      await chat.sessions.disposeAll()

      expect(answer).toContain(word)
    })
  },
)
