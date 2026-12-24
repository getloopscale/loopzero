/**
 * `--preset=bot` layers a team of bots over the default template. Whether the app it makes compiles
 * is checked in CI, which scaffolds one and runs `tsc --noEmit` and its tests on it. These tests hold
 * what that job cannot tell apart: that nothing of the chat is left behind, and that the rest of the
 * default template stays.
 */
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { applyBotPreset } from '../../src/bot-preset.js'

const DEFAULT_TEMPLATE = fileURLToPath(new URL('../../templates/default', import.meta.url))

let app: string
beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), 'bot-preset-'))
  cpSync(DEFAULT_TEMPLATE, app, { recursive: true })
})
afterEach(() => {
  rmSync(app, { recursive: true, force: true })
})

const has = (file: string) => existsSync(join(app, file))
const dependencies = () =>
  (
    JSON.parse(readFileSync(join(app, 'package.json.tmpl'), 'utf-8')) as {
      dependencies: Record<string, string>
    }
  ).dependencies

describe('applyBotPreset', () => {
  it('puts the team of bots in the place of the chat', () => {
    expect(has('src/server/agents/chat.ts')).toBe(true)

    applyBotPreset({ targetDir: app })

    expect(has('src/server/agents/chat.ts')).toBe(false)
    expect(has('src/app/lib/conversations.ts')).toBe(false)
    expect(has('src/server/agents/bot.ts')).toBe(true)
    expect(has('src/server/daemons/routines.ts')).toBe(true)
    expect(has('src/server/daemons/telegram.ts')).toBe(true)
    expect(has('src/app/components/TeamList.tsx')).toBe(true)
  })

  it('keeps what both apps share', () => {
    applyBotPreset({ targetDir: app })
    for (const file of ['src/app/lib/renderable.ts', 'src/app/error.tsx', 'tsconfig.json']) {
      expect(has(file), file).toBe(true)
    }
  })

  it('adds what the bots need to the dependencies and drops none', () => {
    const before = dependencies()
    applyBotPreset({ targetDir: app })
    expect(dependencies()).toMatchObject(before)
    expect(Object.keys(dependencies())).toEqual(
      expect.arrayContaining([
        'loopzero-sdk-tools',
        'loopzero-host',
        'loopzero-gateway-telegram',
        '@mozilla/readability',
        'linkedom',
        'turndown',
      ]),
    )
  })
})
