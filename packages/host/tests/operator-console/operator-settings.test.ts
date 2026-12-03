import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createAdminRpc } from '../../src/admin-rpc/index.js'
import { HostError } from '../../src/host-error.js'
import {
  operatorConsoleMethods,
  type OperatorConfig,
  type OperatorConfigEntry,
} from '../../src/operator-console/index.js'
import { openSessionLabels } from '../../src/sessions/index.js'

const TOKEN = 'operator-settings-token-0123456789'

function endpoint(sources: Parameters<typeof operatorConsoleMethods>[0]) {
  const rpc = createAdminRpc({ token: TOKEN, methods: operatorConsoleMethods(sources) })
  return async (method: string, params?: unknown) => {
    const response = await rpc(
      new Request('http://instance.test/api/v1/admin/rpc', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(params === undefined ? { method } : { method, params }),
      }),
    )
    if (response === undefined) throw new Error('the endpoint did not answer its own path')
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }
}

/** A settings source over a plain object, the way an app's config file and environment would be. */
function memoryConfig(): OperatorConfig & { values: Record<string, string | undefined> } {
  const values: Record<string, string | undefined> = {
    LOOPCLAW_MODEL: 'openrouter/stub',
    OPENROUTER_API_KEY: 'sk-or-secret-value',
    TELEGRAM_BOT_TOKEN: undefined,
    LOOPCLAW_PORT: '4400',
  }
  const shape: Record<string, Omit<OperatorConfigEntry, 'key' | 'set' | 'value'>> = {
    LOOPCLAW_MODEL: { secret: false, applies: 'live' },
    OPENROUTER_API_KEY: { secret: true, applies: 'live' },
    TELEGRAM_BOT_TOKEN: { secret: true, applies: 'restart', channel: 'telegram' },
    LOOPCLAW_PORT: { secret: false, applies: 'restart' },
  }
  return {
    values,
    read: () => ({
      file: '/home/owner/.loopclaw/config.json',
      entries: Object.entries(shape).map(([key, rest]) => ({
        key,
        ...rest,
        set: values[key] !== undefined,
        // The source hands a secret's value over too; the methods must take it out.
        ...(values[key] === undefined ? {} : { value: values[key] }),
      })),
    }),
    set(key, value) {
      if (value === 'bad/model')
        return Promise.reject(new HostError('INVALID_MODEL', 'bad/model is not a route'))
      values[key] = value ?? undefined
      return Promise.resolve()
    },
  }
}

describe('config.get, config.set and secrets.list', () => {
  it('lists every setting and never a secret value', async () => {
    const call = endpoint({ config: memoryConfig() })
    const read = await call('config.get')
    expect(read.status).toBe(200)
    expect(JSON.stringify(read.body)).not.toContain('sk-or-secret-value')
    expect(read.body.payload).toMatchObject({
      file: '/home/owner/.loopclaw/config.json',
      entries: expect.arrayContaining([
        {
          key: 'LOOPCLAW_MODEL',
          secret: false,
          applies: 'live',
          set: true,
          value: 'openrouter/stub',
        },
        { key: 'OPENROUTER_API_KEY', secret: true, applies: 'live', set: true },
        {
          key: 'TELEGRAM_BOT_TOKEN',
          secret: true,
          applies: 'restart',
          channel: 'telegram',
          set: false,
        },
      ]),
    })
    const secrets = await call('secrets.list')
    expect(secrets.body.payload).toEqual({
      secrets: [
        { name: 'OPENROUTER_API_KEY', present: true },
        { name: 'TELEGRAM_BOT_TOKEN', present: false },
      ],
    })
  })

  it('applies a live setting and answers with it', async () => {
    const config = memoryConfig()
    const call = endpoint({ config })
    const set = await call('config.set', { key: 'LOOPCLAW_MODEL', value: 'openrouter/other' })
    expect(set.status).toBe(200)
    expect(set.body.payload).toMatchObject({
      key: 'LOOPCLAW_MODEL',
      applied: 'live',
      entry: { value: 'openrouter/other' },
    })
    expect(config.values.LOOPCLAW_MODEL).toBe('openrouter/other')
  })

  it('refuses a restart-only setting, a secret, an unknown key and a refused value, changing nothing', async () => {
    const config = memoryConfig()
    const call = endpoint({ config })
    const restart = await call('config.set', { key: 'LOOPCLAW_PORT', value: '5000' })
    expect(restart.status).toBe(400)
    expect(JSON.stringify(restart.body)).toContain('restart')
    expect((await call('config.set', { key: 'OPENROUTER_API_KEY', value: 'x' })).status).toBe(400)
    expect((await call('config.set', { key: 'NOPE', value: 'x' })).status).toBe(404)
    expect((await call('config.set', { key: 'LOOPCLAW_MODEL', value: 3 })).status).toBe(400)
    expect((await call('config.set', { key: 'LOOPCLAW_MODEL', value: 'bad/model' })).status).toBe(
      400,
    )
    expect(config.values).toMatchObject({
      LOOPCLAW_PORT: '4400',
      LOOPCLAW_MODEL: 'openrouter/stub',
    })
  })
})

describe('models, extensions, update, memory, login codes and approval history', () => {
  it('passes each source through behind its method', async () => {
    const call = endpoint({
      models: () => ({
        active: 'openrouter/stub',
        fallbacks: ['openrouter/b'],
        catalog: [{ id: 'openrouter/a', label: 'A' }],
        providers: [{ name: 'openrouter', credential: 'present' }],
      }),
      extensions: () => ({
        skills: [{ name: 'weather', source: 'bundled', state: 'unavailable', missing: ['curl'] }],
        plugins: [],
        mcpServers: [{ name: 'files', source: 'stdio', state: 'configured' }],
      }),
      update: () => ({
        version: '0.1.0',
        commit: 'abc',
        command: 'loopclaw update --channel stable',
      }),
      memory: () => ({ enabled: false }),
      loginCodes: { channels: ['whatsapp'], latest: () => ({ text: '██', issuedAt: 5 }) },
      approvalHistory: () => [
        {
          at: '2026-12-03T00:00:01Z',
          tool: 'exec',
          command: 'ls',
          allowed: true,
          decidedBy: 'person',
          reason: 'asked',
        },
        {
          at: '2026-12-03T00:00:00Z',
          tool: 'exec',
          command: 'rm',
          allowed: false,
          decidedBy: 'none',
          reason: 'no asker',
        },
      ],
    })
    expect((await call('models.list')).body.payload).toMatchObject({
      active: 'openrouter/stub',
      fallbacks: ['openrouter/b'],
    })
    expect((await call('extensions.list')).body.payload).toMatchObject({
      skills: [{ name: 'weather', missing: ['curl'] }],
    })
    expect((await call('update.status')).body.payload).toMatchObject({
      version: '0.1.0',
      command: 'loopclaw update --channel stable',
    })
    expect((await call('memory.status')).body.payload).toEqual({ enabled: false })
    expect((await call('channels.login.code', { channel: 'whatsapp' })).body.payload).toEqual({
      channel: 'whatsapp',
      code: { text: '██', issuedAt: 5 },
    })
    expect((await call('channels.login.code', { channel: 'telegram' })).status).toBe(404)
    const history = await call('exec.approvals.history', { limit: 1 })
    expect(history.body.payload).toMatchObject({
      count: 2,
      decisions: [{ command: 'ls', allowed: true }],
    })
    expect((await call('exec.approvals.history', { limit: 0 })).status).toBe(400)
    expect((await call('models.list', { extra: 1 })).status).toBe(400)
  })
})

describe('openSessionLabels and sessions.patch', () => {
  const sessions = () => [
    { id: 'loopclaw-telegram:dm:1-g0', modifiedAt: 2 },
    { id: 'loopclaw-webchat:abc-g1', modifiedAt: 1 },
  ]

  it('renames and archives a session, keeps it on disk, and hides archived ones by default', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'labels-')), 'state', 'session-labels.json')
    const call = endpoint({ sessions, sessionLabels: openSessionLabels(file) })
    const renamed = await call('sessions.patch', {
      id: 'loopclaw-telegram:dm:1-g0',
      title: '  Trip plans ',
    })
    expect(renamed.body.payload).toEqual({
      session: { id: 'loopclaw-telegram:dm:1-g0', modifiedAt: 2, title: 'Trip plans' },
    })
    await call('sessions.patch', { id: 'loopclaw-webchat:abc-g1', archived: true })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      labels: [
        { sessionId: 'loopclaw-telegram:dm:1-g0', title: 'Trip plans' },
        { sessionId: 'loopclaw-webchat:abc-g1', archived: true },
      ],
    })
    expect((await call('sessions.list')).body.payload).toMatchObject({
      count: 1,
      sessions: [{ title: 'Trip plans' }],
    })
    expect((await call('sessions.list', { includeArchived: true })).body.payload).toMatchObject({
      count: 2,
    })
    expect(openSessionLabels(file).get('loopclaw-webchat:abc-g1')).toEqual({
      sessionId: 'loopclaw-webchat:abc-g1',
      archived: true,
    })

    await call('sessions.patch', { id: 'loopclaw-webchat:abc-g1', archived: false })
    await call('sessions.patch', { id: 'loopclaw-telegram:dm:1-g0', title: null })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, labels: [] })
  })

  it('refuses an unknown session, a blank title and an empty patch', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'labels-')), 'session-labels.json')
    const call = endpoint({ sessions, sessionLabels: openSessionLabels(file) })
    expect((await call('sessions.patch', { id: 'nope', title: 'x' })).status).toBe(404)
    expect(
      (await call('sessions.patch', { id: 'loopclaw-webchat:abc-g1', title: '   ' })).status,
    ).toBe(400)
    expect((await call('sessions.patch', { id: 'loopclaw-webchat:abc-g1' })).status).toBe(400)
    expect(
      (await call('sessions.patch', { id: 'loopclaw-webchat:abc-g1', thinking: 'high' })).status,
    ).toBe(400)
  })

  it('refuses a damaged labels file at open', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'labels-')), 'session-labels.json')
    writeFileSync(
      file,
      JSON.stringify({ version: 1, labels: [{ sessionId: 'a', archived: 'yes' }] }),
    )
    expect(() => openSessionLabels(file)).toThrow(/archived that is not a boolean/)
  })

  it('sets a session reasoning level from the accepted ones', async () => {
    const levels = new Map<string, string>()
    const call = endpoint({
      sessions,
      sessionThinking: {
        levels: ['off', 'low', 'high'],
        get: (id) => levels.get(id),
        set: (id, level) => {
          levels.set(id, level)
        },
      },
    })
    expect(
      (await call('sessions.patch', { id: 'loopclaw-webchat:abc-g1', thinking: 'turbo' })).status,
    ).toBe(400)
    const set = await call('sessions.patch', { id: 'loopclaw-webchat:abc-g1', thinking: 'high' })
    expect(set.body.payload).toMatchObject({ session: { thinking: 'high' } })
    expect((await call('sessions.list')).body.payload).toMatchObject({
      thinkingLevels: ['off', 'low', 'high'],
    })
  })
})
