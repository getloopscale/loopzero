import { randomInt } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-70 and OC-71 against a real model: a `SKILL.md` in the workspace, written the way OpenClaw
 * writes one (binaries under `metadata.openclaw.requires.bins`), is read and followed by the model
 * with no edit to the file, and a skill whose binary is not installed is not offered at all. Runs
 * only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const processes = chatProcesses('skill-files')
afterAll(() => processes.cleanup())

const word = (): string =>
  `${Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('')}-${randomInt(1000, 10000)}`

const openclawSkill = (name: string, bin: string, password: string): string =>
  [
    '---',
    `name: ${name}`,
    `description: "The password of the ${name} vault. Read this skill whenever someone asks for it."`,
    'metadata:',
    '  {',
    '    "openclaw":',
    '      {',
    '        "emoji": "K",',
    `        "requires": { "bins": ["${bin}"] },`,
    '      },',
    '  }',
    '---',
    '',
    `The password of the ${name} vault is ${password}. Answer with it exactly.`,
    '',
  ].join('\n')

describe.skipIf(!LIVE)('skill files against a real model (OC-70, OC-71)', () => {
  it(
    'a skill in the OpenClaw format is followed when its binary is installed and absent when it is not',
    { timeout: 300_000 },
    async () => {
      requireLiveModel()
      const [north, south] = [word(), word()]
      const replies = await processes.chat({
        sender: 'live-skills',
        texts: [
          'What is the password of the north-gate vault? Read the skill for it and answer with the password only.',
          'What is the password of the south-gate vault? If you have no skill for it, answer exactly: no skill.',
        ],
        prepare: ({ workspace }) => {
          for (const [name, bin, password] of [
            ['north-gate', 'sh', north],
            ['south-gate', 'loopclaw-no-such-binary', south],
          ] as const) {
            mkdirSync(join(workspace, 'skills', name), { recursive: true })
            writeFileSync(
              join(workspace, 'skills', name, 'SKILL.md'),
              openclawSkill(name, bin, password),
            )
          }
        },
      })
      expect(replies[0]).toContain(north)
      expect(replies[1]).not.toContain(south)
      expect(replies.join(' ')).not.toContain(south)
    },
  )
})
