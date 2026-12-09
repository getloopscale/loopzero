import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { cleanScratch, harness } from './support/cli-harness.js'

/**
 * `loopclaw doctor` tests the model key against the provider and looks for the running instance
 * (getloopscale/loopzero#59). On 2026-12-09 it reported "0 failed of 3" on a fresh install whose
 * service was not running and whose key had never been tried.
 */

afterEach(cleanScratch)

const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef'
const PORT = '4399'

interface Answers {
  readonly key?: () => Response
  readonly health?: () => Response
}

function doctorOn(answers: Answers, model = 'openrouter/some/model') {
  const h = harness()
  const workspace = join(h.io.homeDir, 'workspace')
  const state = join(h.io.homeDir, 'state-dir')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(state, { recursive: true })
  const path = join(h.io.homeDir, 'loopclaw.env')
  writeFileSync(path, `LOOPCLAW_MODEL="${model}"\nOPENROUTER_API_KEY="${KEY}"\nLOOPCLAW_PORT="${PORT}"\n`)
  Object.assign(h.io.env, {
    LOOPCLAW_CONFIG: path,
    LOOPCLAW_OWNERS: 'telegram:1',
    LOOPCLAW_STATE_DIR: state,
    LOOPCLAW_WORKSPACE: workspace,
  })
  const asked: { url: string; authorization: string | null }[] = []
  const unreachable = (): Response => {
    throw new TypeError('fetch failed')
  }
  const io = {
    ...h.io,
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input)
      asked.push({ url, authorization: new Headers(init?.headers).get('authorization') })
      if (url === 'https://openrouter.ai/api/v1/key') return (answers.key ?? unreachable)()
      if (url === `http://127.0.0.1:${PORT}/health`) return (answers.health ?? unreachable)()
      throw new Error(`unexpected request to ${url}`)
    },
  }
  return { run: (...args: string[]) => runCli(['doctor', ...args], io), out: h.stdout, asked }
}

const keyInfo = (data: Record<string, unknown>) => () =>
  Response.json({ data: { label: 'k', limit: null, limit_remaining: null, usage: 0, is_free_tier: false, ...data } })
const refused = (status: number) => () =>
  Response.json({ error: { code: status, message: 'User not found.' } }, { status })
const healthy = () => Response.json({ status: 'ok' })

describe('doctor against the provider and the running instance', () => {
  it('passes with a key the provider accepts and an instance that answers', async () => {
    const doctor = doctorOn({ key: keyInfo({}), health: healthy })

    expect(await doctor.run()).toBe(0)
    expect(doctor.out()).toMatch(/model key.*accepted/i)
  })

  it('fails the model key the provider refuses, naming HTTP 401', async () => {
    const doctor = doctorOn({ key: refused(401), health: healthy })

    expect(await doctor.run()).toBe(3)
    expect(doctor.out()).toContain('HTTP 401')
  })

  it('fails a key whose spending limit is used up', async () => {
    const doctor = doctorOn({ key: keyInfo({ limit: 5, limit_remaining: 0 }), health: healthy })

    expect(await doctor.run()).toBe(3)
    expect(doctor.out()).toMatch(/spending limit/i)
  })

  it('warns that a paid model answers 402 on an account that never bought credit', async () => {
    const doctor = doctorOn({ key: keyInfo({ is_free_tier: true }), health: healthy })

    expect(await doctor.run()).toBe(0)
    expect(doctor.out()).toContain('402')
  })

  it('does not warn about credit for a free model', async () => {
    const doctor = doctorOn({ key: keyInfo({ is_free_tier: true }), health: healthy }, 'openrouter/some/model:free')

    await doctor.run()

    expect(doctor.out()).not.toContain('402')
  })

  it('warns and prints loopclaw start when nothing answers on the port', async () => {
    const doctor = doctorOn({ key: keyInfo({}) })

    expect(await doctor.run()).toBe(0)
    expect(doctor.out()).toContain('loopclaw start')
  })

  it('warns, without failing, when the provider cannot be reached', async () => {
    const doctor = doctorOn({ health: healthy })

    expect(await doctor.run()).toBe(0)
    expect(doctor.out()).toContain('--offline')
  })

  it('sends the key only to the provider and never prints it', async () => {
    const doctor = doctorOn({ key: refused(401), health: healthy })

    await doctor.run()

    expect(doctor.asked.filter((r) => r.authorization !== null).map((r) => r.url)).toEqual([
      'https://openrouter.ai/api/v1/key',
    ])
    expect(doctor.out()).not.toContain(KEY)
  })

  it('makes no request with --offline', async () => {
    const doctor = doctorOn({ key: keyInfo({}), health: healthy })

    expect(await doctor.run('--offline')).toBe(0)
    expect(doctor.asked).toEqual([])
  })
})
