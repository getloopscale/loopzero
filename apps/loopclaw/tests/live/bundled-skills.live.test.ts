import { spawnSync } from 'node:child_process'

import { afterAll, describe, expect, it } from 'vitest'

import { bundledSkills } from '../../src/skills/registry.js'
import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-74 against a real model: the skills LoopClaw bundles are offered to a chat agent by name, a
 * skill whose program is not installed is left out, and the model reads a skill's body when asked.
 * Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const processes = chatProcesses('bundled-skills')
afterAll(() => processes.cleanup())

const onPath = (bin: string): boolean => spawnSync('sh', ['-c', `command -v ${bin}`]).status === 0

describe.skipIf(!LIVE)('bundled skills against a real model', () => {
  it(
    'a chat agent names the bundled skills whose programs are installed, leaves the others out, and reads one',
    { timeout: 300_000 },
    async () => {
      requireLiveModel()
      const skills = bundledSkills()
      const offered = skills.filter((skill) => (skill.requiresBins ?? []).every(onPath)).map((skill) => skill.name)
      const withheld = skills.map((skill) => skill.name).filter((name) => !offered.includes(name))
      // The check needs both sides: a machine with every program, or with none, proves less.
      expect(offered.length).toBeGreaterThanOrEqual(4)
      expect(withheld.length).toBeGreaterThanOrEqual(1)
      // The second question reads `pdf-text`, which is offered only with `pdftotext` on PATH. Without
      // it the model was right to say it had no such skill, and the failure named the wrong thing.
      expect(offered, 'pdf-text needs pdftotext on PATH (poppler-utils)').toContain('pdf-text')

      const replies = await processes.chat({
        sender: 'live-bundled-skills',
        texts: [
          'List the exact names of every skill you are offered, one name per line, and nothing else.',
          'Read your pdf-text skill. According to it, what does an empty result mean? Answer in one sentence.',
        ],
      })
      const listed = replies[0]?.toLowerCase() ?? ''
      expect(offered.filter((name) => !listed.includes(name))).toEqual([])
      expect(withheld.filter((name) => listed.includes(name))).toEqual([])
      expect(replies[1]?.toLowerCase()).toMatch(/scanned|no text layer|ocr/)
    },
  )
})
