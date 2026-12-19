import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'
import { liveModelSecrets } from './support/live-model.js'

/**
 * OC-105 on a channel, against a real model: the commands the instance answers itself are answered
 * between real turns of one conversation, they leave that conversation as it was, and `/new` ends
 * it. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const WORD = 'QUOKKA-7731'
const processes = chatProcesses('commands')
afterAll(() => processes.cleanup())

describe.skipIf(!LIVE)('chat commands against a real model', () => {
  it('an owner lists skills, plugins, MCP servers and settings between turns, then starts afresh', { timeout: 400_000 }, async () => {
    requireLiveModel()
    const [noted, help, skills, config, plugins, mcp, reasoning, recalled, fresh, forgotten] = await processes.chat({
      sender: 'live-commands',
      texts: [
        `The codeword is ${WORD}. Reply with the single word: noted`,
        '/help',
        '/skills',
        '/config',
        '/plugins',
        '/mcp',
        '/reasoning on',
        'What is the codeword? Reply with it alone.',
        '/new',
        'What codeword did I give you? If I gave you none, reply with the single word: none',
      ],
      prepare: ({ workspace }) => {
        mkdirSync(join(workspace, 'skills', 'tide-table'), { recursive: true })
        writeFileSync(
          join(workspace, 'skills', 'tide-table', 'SKILL.md'),
          '---\nname: tide-table\ndescription: Reads a tide table for a harbour.\n---\n\nAsk which harbour, then read the table.\n',
        )
      },
    })
    expect(noted).not.toBe('')
    for (const command of ['/skills', '/plugins', '/mcp', '/config', '/reasoning on|off', '/new, /reset']) expect(help, command).toContain(command)
    expect(skills).toMatch(/^Skills \(\d+\):/)
    expect(skills).toContain('- tide-table: Reads a tide table for a harbour.')
    expect(config).toContain('- LOOPCLAW_MODEL')
    expect(config).toContain('- LOOPCLAW_OWNERS')
    for (const secret of [...liveModelSecrets(), process.env.LOOPCLAW_MODEL]) {
      if (secret) expect(config).not.toContain(secret)
    }
    expect(plugins).toBe('No plugin is installed (loopclaw plugins install <dir>).')
    expect(mcp).toBe('No MCP server is configured (LOOPCLAW_EXTERNAL_TOOLS).')
    expect(reasoning).toBe('This chat now shows the model reasoning.')
    expect(recalled).toContain(WORD)
    expect(fresh).toContain('new conversation')
    expect(forgotten).not.toContain(WORD)
  })
})
