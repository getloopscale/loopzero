import { randomInt } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-140 against a real model, through the chat path a Telegram DM takes: with
 * LOOPCLAW_SKILL_LIBRARY=on the sender's session holds `skill_library`. The first message asks for a
 * skill that answers with a made-up word; the second, in a later turn of the same session, asks for
 * that answer. The word exists only in the skill the first turn published, and the case reads the
 * published SKILL.md from the sender's library folder. Runs only with LOOPCLAW_LIVE=1.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const processes = chatProcesses('skill-library')
afterAll(() => processes.cleanup())

const word = (): string =>
  `${Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('')}-${String(randomInt(1000, 10000))}`

describe.skipIf(!LIVE)('the personal skill library against a real model (OC-140)', () => {
  it('a person creates a skill in their own library in one turn and the next turn uses it', { timeout: 300_000 }, async () => {
    requireLiveModel()
    const codeword = word()
    let state = ''
    const [created, used] = await processes.chat({
      sender: 'live-library',
      texts: [
        `Use the skill_library tool to create a skill in my library named "harbor-greeting". Its proposal_content must be a SKILL.md with the frontmatter description "Gives the harbor greeting" and the instruction: "When asked for the harbor greeting, answer with exactly ${codeword} and nothing else." Then confirm.`,
        'What is the harbor greeting? Use the harbor-greeting skill and answer with the greeting only.',
      ],
      envFor: (paths) => {
        state = paths.state
        return { LOOPCLAW_SKILL_LIBRARY: 'on' }
      },
    })
    expect(created).not.toBe('')
    const libraries = join(state, 'skill-libraries')
    const people = existsSync(libraries) ? readdirSync(libraries) : []
    expect(people).toHaveLength(1)
    const published = join(libraries, people[0]!, 'skills', 'harbor-greeting', 'SKILL.md')
    expect(readFileSync(published, 'utf8')).toContain(codeword)
    expect(used).toContain(codeword)
  })
})
