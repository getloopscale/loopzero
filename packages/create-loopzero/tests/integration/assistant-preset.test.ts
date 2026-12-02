import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { scaffold } from '../../src/index.js'
import {
  type AssistantProject,
  assistantProject,
  canRunAssistant,
} from '../support/assistant-project.js'

describe('--preset=assistant scaffold', () => {
  let project: AssistantProject

  beforeAll(() => {
    project = assistantProject('ada')
  })
  afterAll(() => {
    rmSync(project.root, { recursive: true, force: true })
  })

  it('ships the entry, the assistant, a skill and the ignore file, with the name filled in', () => {
    for (const file of [
      'main.mjs',
      'assistant.mjs',
      'app.mjs',
      'README.md',
      '.gitignore',
      'skills/daily-briefing/SKILL.md',
    ]) {
      expect(existsSync(join(project.dir, file)), file).toBe(true)
    }
    expect(readFileSync(join(project.dir, 'app.mjs'), 'utf-8')).toContain(
      "export const APP = 'ada'",
    )
    expect(readFileSync(join(project.dir, 'README.md'), 'utf-8')).toContain('# ada')
    expect(existsSync(join(project.dir, 'app.mjs.tmpl'))).toBe(false)
  })

  it('depends only on loopzero packages and the Telegram client they need', () => {
    const pkg = JSON.parse(readFileSync(join(project.dir, 'package.json'), 'utf-8')) as {
      name: string
      dependencies: Record<string, string>
    }
    expect(pkg.name).toBe('ada')
    expect(Object.keys(pkg.dependencies).filter((name) => !name.startsWith('loopzero-'))).toEqual([
      'grammy',
    ])
  })

  it('imports every capability from a loopzero package', () => {
    const assistant = readFileSync(join(project.dir, 'assistant.mjs'), 'utf-8')
    const imported = [...assistant.matchAll(/from '([^'.][^']*)'/g)].map((match) => match[1])
    expect(
      imported
        .filter((specifier) => !specifier?.startsWith('node:'))
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      'loopzero-agents/tools',
      'loopzero-gateway-agent',
      'loopzero-host/channel-assistant',
      'loopzero-host/web-chat',
      'loopzero-presenter',
      'loopzero-sdk',
      'loopzero-sdk/skills',
    ])
  })

  it('refuses to combine with other templates', () => {
    expect(() =>
      scaffold(join(project.root, 'x'), 'x', 'default', { assistantPreset: true, bare: true }),
    ).toThrow(/standalone/)
    expect(() =>
      scaffold(join(project.root, 'y'), 'y', 'default', {
        assistantPreset: true,
        daemonPreset: true,
      }),
    ).toThrow(/standalone/)
  })

  // Each call starts a node process; under a loaded machine that alone can pass 5 s.
  it.skipIf(!canRunAssistant)(
    'refuses to start before onboard, naming the command',
    () => {
      expect(() => project.main([])).toThrow(
        /ADA_CONFIG points to a file that does not exist[\s\S]*Run: node main\.mjs onboard/,
      )
      // With no config file named and none at the default path, the missing setting is what it names.
      expect(() => project.main([], { ADA_CONFIG: undefined })).toThrow(
        /ADA_MODEL_KEY is not set\. Run: node main\.mjs onboard/,
      )
    },
    60_000,
  )

  it.skipIf(!canRunAssistant)(
    'onboard --yes needs the name of the variable that holds the key',
    () => {
      expect(() => project.main(['onboard', '--yes'])).toThrow(/--key-from-env/)
    },
  )

  it.skipIf(!canRunAssistant)(
    'onboard writes a private config, the web chat answers only with its token, and SIGTERM stops it',
    async () => {
      project.main(['onboard', '--yes', '--key-from-env', 'FAKE_MODEL_KEY'], {
        FAKE_MODEL_KEY: 'sk-not-a-real-key-000000',
      })
      expect(statSync(project.configPath).mode & 0o777).toBe(0o600)
      const config = readFileSync(project.configPath, 'utf-8')
      expect(config).toMatch(/^ADA_WEBCHAT_TOKEN=.{20,}$/m)
      expect(config).not.toContain('TELEGRAM')
      const link = project.main(['token']).trim()
      expect(link).toBe(`http://127.0.0.1:8787/#token=${project.setting('WEBCHAT_TOKEN')}`)

      // Port 0: the test must not depend on 8787 being free.
      project.env.ADA_WEBCHAT_PORT = '0'
      const running = await project.start()
      try {
        expect(running.output()).toContain('ada started (channels: none')
        const page = await fetch(`http://127.0.0.1:${String(running.port)}/`)
        expect(page.status).toBe(200)
        expect(await page.text()).toContain('<title>ada</title>')
        expect((await running.ask('tab', 'hi', 'a-wrong-token-of-enough-length')).status).toBe(401)
      } finally {
        expect(await running.stop()).toBe(0)
      }
      expect(existsSync(join(project.stateDir, 'workspace'))).toBe(true)
    },
    60_000,
  )

  it.skipIf(!canRunAssistant)('a Telegram token with no owner is refused at start', () => {
    expect(() => project.main([], { ADA_TELEGRAM_BOT_TOKEN: '1:token' })).toThrow(
      /needs ADA_TELEGRAM_OWNER/,
    )
  })
})
