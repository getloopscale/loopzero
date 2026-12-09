import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { runCli } from '../src/cli.js'
import { logPath } from '../src/daemon-common.js'
import { resolveInstance } from '../src/instance.js'
import { teeOutput } from 'loopzero-host'
import { spawn } from 'node:child_process'

import { isSupervised, RESTART_AFTER_PID_VARIABLE, waitForPredecessor } from 'loopzero-host/service'
import { reloadConfiguration, watchConfiguration } from '../src/ops/hot-reload.js'
import { credentialDefect } from '../src/ops/doctor.js'
import { cleanScratch, harness } from './support/cli-harness.js'
import { parseEnv } from 'node:util'

afterEach(cleanScratch)

const KEY = 'sk-test-0123456789abcdef'

function configured(text: string, extra: NodeJS.ProcessEnv = {}) {
  const h = harness()
  const path = join(h.io.homeDir, 'loopclaw.env')
  writeFileSync(path, text)
  Object.assign(h.io.env, { LOOPCLAW_CONFIG: path }, extra)
  return { h, path }
}

/** The owner, state and workspace settings the start needs, with the workspace and state directories created. */
function startable(h: ReturnType<typeof harness>): Record<string, string> {
  const workspace = join(h.io.homeDir, 'workspace')
  const state = join(h.io.homeDir, 'state-dir')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(state, { recursive: true })
  return { LOOPCLAW_OWNERS: 'telegram:1', LOOPCLAW_STATE_DIR: state, LOOPCLAW_WORKSPACE: workspace }
}

/** The settings a file holds, as the string map `reloadConfiguration` takes (`parseEnv` types each value as possibly undefined). */
function parsedFile(path: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const [key, value] of Object.entries(parseEnv(readFileSync(path, 'utf8')))) {
    if (value !== undefined) parsed[key] = value
  }
  return parsed
}

describe('hot reload', () => {
  it('applies a model change to the running environment without a restart', () => {
    const { path } = configured(`LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const previous = parsedFile(path)
    const env: Record<string, string | undefined> = { ...previous }
    writeFileSync(path, `LOOPCLAW_MODEL="b"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="9"\n`)

    const { result, accepted } = reloadConfiguration(path, env, previous)

    expect(env.LOOPCLAW_MODEL).toBe('b')
    expect(result).toEqual({
      kind: 'applied',
      applied: ['LOOPCLAW_MODEL'],
      restartRequired: ['LOOPCLAW_PORT'],
    })
    expect(env.LOOPCLAW_PORT).toBeUndefined()
    expect(accepted.LOOPCLAW_MODEL).toBe('b')
  })

  it('leaves a caller-set variable and refuses a file that loses the model', () => {
    const { path } = configured(`LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const previous = parsedFile(path)
    const env: Record<string, string | undefined> = { ...previous, LOOPCLAW_MODEL: 'from-env' }
    writeFileSync(path, `LOOPCLAW_MODEL="b"\nLOOPZERO_API_KEY="${KEY}"\n`)
    expect(reloadConfiguration(path, env, previous).result.kind).toBe('unchanged')
    expect(env.LOOPCLAW_MODEL).toBe('from-env')

    const running: Record<string, string | undefined> = { ...previous }
    writeFileSync(path, `LOOPZERO_API_KEY="${KEY}"\n`)
    const refused = reloadConfiguration(path, running, previous)
    expect(refused.result.kind).toBe('refused')
    expect(running.LOOPCLAW_MODEL).toBe('a')
    expect(JSON.stringify(refused.result)).not.toContain(KEY)
  })

  it('the watcher applies an edit to the file after the debounce', async () => {
    const { path } = configured(`LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const env: Record<string, string | undefined> = { ...parsedFile(path) }
    const lines: string[] = []
    const watcher = watchConfiguration(path, env, { debounceMs: 20, write: (l) => lines.push(l) })
    try {
      writeFileSync(path, `LOOPCLAW_MODEL="c"\nLOOPZERO_API_KEY="${KEY}"\n`)
      const deadline = Date.now() + 3000
      while (env.LOOPCLAW_MODEL !== 'c' && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 25))
      expect(env.LOOPCLAW_MODEL).toBe('c')
      expect(lines.join('\n')).toContain('applied LOOPCLAW_MODEL')
    } finally {
      watcher.close()
    }
  })
})

describe('a hot change reaching the open chats (getloopscale/loopzero#49)', () => {
  async function applied(first: string, second: string): Promise<string[][]> {
    const { path } = configured(first)
    const env: Record<string, string | undefined> = { ...parsedFile(path) }
    const calls: string[][] = []
    const lines: string[] = []
    const watcher = watchConfiguration(path, env, {
      debounceMs: 20,
      write: (l) => lines.push(l),
      hotApplied: (keys) => void calls.push([...keys]),
    })
    try {
      writeFileSync(path, second)
      const deadline = Date.now() + 3000
      while (lines.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
    } finally {
      watcher.close()
    }
    return calls
  }

  it('names the hot settings a reload applied', async () => {
    const calls = await applied(
      `LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\n`,
      `LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}x"\n`,
    )

    expect(calls).toEqual([['LOOPZERO_API_KEY']])
  })

  it('stays quiet when the reload was refused', async () => {
    const calls = await applied(`LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\n`, `LOOPZERO_API_KEY="${KEY}"\n`)

    expect(calls).toEqual([])
  })
})

describe('self-restart on a start-only change', () => {
  const file = (port: string): string =>
    `LOOPCLAW_MODEL="a"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="${port}"\n`
  async function watched(
    first: string,
    second: string,
  ): Promise<{ restarts: number; lines: string[] }> {
    const { path } = configured(file(first))
    const env: Record<string, string | undefined> = { ...parsedFile(path) }
    const seen = { restarts: 0, lines: [] as string[] }
    const watcher = watchConfiguration(path, env, {
      debounceMs: 20,
      write: (l) => seen.lines.push(l),
      restart: () => void seen.restarts++,
    })
    try {
      writeFileSync(path, file(second))
      const deadline = Date.now() + 1500
      while (seen.lines.length === 0 && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 25))
      await new Promise((r) => setTimeout(r, 100))
    } finally {
      watcher.close()
    }
    return seen
  }

  it('asks for a restart when a start-only setting changed to a valid value', async () => {
    const seen = await watched('1', '2')
    expect(seen.restarts).toBe(1)
    expect(seen.lines.join('\n')).toContain('restart required for LOOPCLAW_PORT')
  })

  it('keeps the running instance when the new file would be refused at the start', async () => {
    const seen = await watched('1', 'not-a-port')
    expect(seen.restarts).toBe(0)
    expect(seen.lines.join('\n')).toContain('reload refused')
  })

  it('leaves the restart to the service manager only where one restarts on a failed exit', () => {
    expect(isSupervised({ INVOCATION_ID: 'abc' }, 'linux')).toBe(true)
    expect(isSupervised({}, 'linux')).toBe(false)
    expect(isSupervised({ XPC_SERVICE_NAME: 'loopclaw.default' }, 'darwin')).toBe(true)
    expect(isSupervised({ XPC_SERVICE_NAME: '0' }, 'darwin')).toBe(false)
    expect(isSupervised({ INVOCATION_ID: 'abc' }, 'win32')).toBe(false)
  })

  it('a successor waits for its predecessor and clears the marker', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},300)'])
    const env: NodeJS.ProcessEnv = { [RESTART_AFTER_PID_VARIABLE]: String(child.pid) }
    const started = Date.now()
    await waitForPredecessor(env)
    expect(Date.now() - started).toBeGreaterThan(100)
    expect(env[RESTART_AFTER_PID_VARIABLE]).toBeUndefined()
  })
})

describe('doctor, status and logs', () => {
  it('doctor exits 0 on a sound configuration', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="0"\n`)
    Object.assign(h.io.env, startable(h))
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(0)
  })

  it('doctor exits non-zero on a broken credential without printing it', async () => {
    const bad = 'your-api-key'
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${bad}"\n`)
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(3)
    expect(h.stdout()).toContain('LOOPZERO_API_KEY is a placeholder')
    expect(h.stdout()).not.toContain(bad)

    const spaced = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY} tail"\n`)
    expect(await runCli(['doctor', '--offline'], spaced.h.io)).toBe(3)
    expect(spaced.h.stdout()).not.toContain(KEY)
  })

  it('doctor fails when the model or key is missing', async () => {
    const { h } = configured('LOOPZERO_API_KEY="short"\n')
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(3)
    expect(h.stdout()).toContain('LOOPCLAW_MODEL')
  })

  it('doctor --fix narrows the file mode and creates the state directory, leaving the secret as it was', async () => {
    const text = `LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="0"\n`
    const { h, path } = configured(text)
    const state = join(h.io.homeDir, 'state', 'loopclaw')
    Object.assign(h.io.env, startable(h), { LOOPCLAW_STATE_DIR: state })
    chmodSync(path, 0o644)
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(3)
    expect(h.stdout()).toContain('LOOPCLAW_STATE_DIR')
    expect(existsSync(state)).toBe(false)
    expect(statSync(path).mode & 0o777).toBe(0o644)

    expect(await runCli(['doctor', '--fix', '--offline'], h.io)).toBe(0)
    expect(h.stdout()).toContain('fixed SA-001')
    expect(h.stdout()).toContain('fixed LOOPCLAW_STATE_DIR')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(state).mode & 0o777).toBe(0o700)
    expect(readFileSync(path, 'utf8')).toBe(text)
    expect(h.stdout()).not.toContain(KEY)
  })

  it('doctor fails naming a workspace policy rule that forbids LOOPCLAW_DM_POLICY=open', async () => {
    const { h, path } = configured(
      `LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_DM_POLICY="open"\n`,
    )
    const policy = join(dirname(path), 'policy.json')
    writeFileSync(
      policy,
      JSON.stringify({
        rules: [{ id: 'no-open-dm', variable: 'LOOPCLAW_DM_POLICY', forbid: ['open'] }],
      }),
    )
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(3)
    expect(h.stdout()).toContain('policy no-open-dm: LOOPCLAW_DM_POLICY')
    const ok = configured(
      `LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_DM_POLICY="pairing"\nLOOPCLAW_PORT="0"\n`,
    )
    writeFileSync(join(dirname(ok.path), 'policy.json'), readFileSync(policy))
    Object.assign(ok.h.io.env, startable(ok.h))
    expect(await runCli(['doctor', '--offline'], ok.h.io)).toBe(0)
  })

  it('doctor reports warnings without failing and prints no credential', async () => {
    const { h, path } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="0"\n`)
    chmodSync(path, 0o644)
    Object.assign(h.io.env, startable(h))
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(0)
    expect(h.stdout()).toContain('SA-001')
    expect(h.stdout()).not.toContain(KEY)
  })

  it('doctor fails naming each setting the start refuses, never its value', async () => {
    const refused: ReadonlyArray<readonly [string, string]> = [
      ['LOOPCLAW_THINKING="loud"\nLOOPCLAW_PORT="0"', 'LOOPCLAW_THINKING'],
      ['LOOPCLAW_PORT="99999"', 'LOOPCLAW_PORT'],
      ['LOOPCLAW_CONTROL_TOKEN="short-control-token"\nLOOPCLAW_PORT="0"', 'LOOPCLAW_CONTROL_TOKEN'],
    ]
    for (const [lines, variable] of refused) {
      const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n${lines}\n`)
      expect(await runCli(['doctor', '--offline'], h.io), variable).toBe(3)
      expect(h.stdout(), variable).toContain(`✗ settings: ${variable}`)
      expect(h.stdout()).not.toContain('short-control-token')
    }
  })

  it('doctor fails on each owner, state or workspace setting the start refuses, and passes once all are set', async () => {
    for (const variable of ['LOOPCLAW_OWNERS', 'LOOPCLAW_STATE_DIR', 'LOOPCLAW_WORKSPACE']) {
      const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="0"\n`)
      const settings = startable(h)
      delete settings[variable]
      Object.assign(h.io.env, settings)
      expect(await runCli(['doctor', '--offline'], h.io), variable).toBe(3)
      expect(h.stdout(), variable).toContain(`✗ settings: ${variable}`)
    }
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="0"\n`)
    Object.assign(h.io.env, startable(h))
    expect(await runCli(['doctor', '--offline'], h.io)).toBe(0)
  })

  it('status counts an instance answering /health on the configured port as running, with no service installed', async () => {
    const server = createServer((request, response) => {
      response.writeHead(request.url === '/health' ? 200 : 404).end('{"status":"ok"}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const notInstalled = (): Promise<{ code: number; stdout: string; stderr: string }> =>
      Promise.resolve({ code: 3, stdout: '', stderr: '' })
    try {
      const up = configured(`LOOPCLAW_MODEL="m1"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="${port}"\n`)
      up.h.useRunner(notInstalled)
      expect(await runCli(['status'], up.h.io)).toBe(0)
      expect(up.h.stdout()).toContain(`running: http://127.0.0.1:${port}/health answers\n`)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
    const down = configured(`LOOPCLAW_MODEL="m1"\nLOOPZERO_API_KEY="${KEY}"\nLOOPCLAW_PORT="${port}"\n`)
    down.h.useRunner(notInstalled)
    expect(await runCli(['status'], down.h.io)).not.toBe(0)
    expect(down.h.stdout()).toContain(`running: nothing answers http://127.0.0.1:${port}/health`)
  })

  it('doctor refuses an unknown flag', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`)
    expect(await runCli(['doctor', '--force'], h.io)).toBe(2)
  })

  it('status names the instance, model and service state, never a key', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m1"\nLOOPZERO_API_KEY="${KEY}"\n`)
    h.useRunner(() => Promise.resolve({ code: 3, stdout: '', stderr: '' }))
    const code = await runCli(['status'], h.io)
    expect(code).not.toBe(0)
    expect(h.stdout()).toContain('model: m1')
    expect(h.stdout()).not.toContain(KEY)
  })

  it('logs masks configured credentials from a file', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const log = join(h.io.homeDir, 'out.log')
    writeFileSync(log, `one\nkey ${KEY} leaked\nlast\n`)
    expect(await runCli(['logs', '--lines', '2', '--file', log], h.io)).toBe(0)
    expect(h.stdout()).toContain('[redacted]')
    expect(h.stdout()).not.toContain(KEY)
    expect(h.stdout()).not.toContain('one')
  })

  it('logs --follow prints the tail, then each new whole line as it is written, masked', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const log = join(h.io.homeDir, 'out.log')
    writeFileSync(log, 'old\n')
    const stop = new AbortController()
    Object.assign(h.io, { followSignal: stop.signal })
    const running = runCli(['logs', '--follow', '--lines', '1', '--file', log], h.io)
    const wait = async (text: string): Promise<void> => {
      const deadline = Date.now() + 5_000
      while (!h.stdout().includes(text)) {
        if (Date.now() > deadline) throw new Error(`"${text}" never printed: ${h.stdout()}`)
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
    await wait('old\n')
    // The key arrives in two writes: a line is printed whole, so the mask sees all of it.
    appendFileSync(log, `key ${KEY.slice(0, 8)}`)
    appendFileSync(log, `${KEY.slice(8)} leaked\nnext\n`)
    await wait('next\n')
    stop.abort()
    expect(await running).toBe(0)
    expect(h.stdout()).toBe('old\nkey [redacted] leaked\nnext\n')
  })

  it('health exits 0 when the instance answers /health, and 1 with the reason when it does not', async () => {
    const server = createServer((request, response) => {
      response
        .writeHead(request.url === '/health' ? 200 : 404, { 'content-type': 'application/json' })
        .end('{"status":"ok"}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const up = configured(`LOOPCLAW_PORT="${port}"\n`)
      expect(await runCli(['health'], up.h.io)).toBe(0)
      expect(up.h.stdout()).toBe(`ok: http://127.0.0.1:${port}/health\n`)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
    const down = configured(`LOOPCLAW_PORT="${port}"\n`)
    expect(await runCli(['health'], down.h.io)).toBe(1)
    expect(down.h.stdout()).toContain(`not reachable: http://127.0.0.1:${port}/health`)
  })

  it('logs reads LOOPCLAW_LOG_FILE as the container does, written by the tee, masked', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const log = join(h.io.homeDir, 'state', 'loopclaw.log')
    const stream = { write: (_chunk: string): boolean => true }
    const restore = teeOutput({
      file: log,
      streams: [stream as unknown as NodeJS.WriteStream],
      maxBytes: 1024 * 1024,
      keep: 1,
    })
    stream.write(`started\nkey ${KEY} leaked\n`)
    restore()
    Object.assign(h.io.env, { LOOPCLAW_LOG_FILE: log })
    h.useRunner(() => Promise.reject(new Error('journalctl must not run')))
    expect(await runCli(['logs', '--lines', '5'], h.io)).toBe(0)
    expect(h.stdout()).toContain('started')
    expect(h.stdout()).toContain('[redacted]')
    expect(h.stdout()).not.toContain(KEY)
  })

  it('logs_on_windows_prints_the_last_lines_of_the_tee_file_masked', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const log = join(h.io.homeDir, 'win.log')
    writeFileSync(log, `old\nkey ${KEY} leaked\nlast\n`)
    Object.assign(h.io, { platform: 'win32' })
    h.useRunner(() => Promise.reject(new Error('no service command may run')))
    expect(await runCli(['logs', '--lines', '2', '--file', log], h.io)).toBe(0)
    expect(h.stdout()).toContain('[redacted]')
    expect(h.stdout()).toContain('last')
    expect(h.stdout()).not.toContain('old')
    expect(h.stdout()).not.toContain(KEY)
  })

  it('logs_on_windows_without_a_file_prints_the_last_lines_of_the_default_tee_file_masked', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const label = resolveInstance(h.io.env, { homeDir: h.io.homeDir }).label
    const log = logPath(label, h.io.homeDir)
    mkdirSync(dirname(log), { recursive: true })
    writeFileSync(log, `old\nkey ${KEY} leaked\nlast\n`)
    Object.assign(h.io, { platform: 'win32' })
    h.useRunner(() => Promise.reject(new Error('no service command may run')))
    expect(await runCli(['logs', '--lines', '2'], h.io)).toBe(0)
    expect(h.stdout()).toBe('key [redacted] leaked\nlast\n')
  })

  it('logs falls back to the journal and reports its failure', async () => {
    const { h } = configured(`LOOPCLAW_MODEL="m"\nLOOPZERO_API_KEY="${KEY}"\n`)
    const calls: string[][] = []
    h.useRunner((cmd, args) => {
      calls.push([cmd, ...args])
      return Promise.resolve({ code: 0, stdout: `x ${KEY}\n`, stderr: '' })
    })
    expect(await runCli(['logs'], h.io)).toBe(0)
    expect(calls[0]?.[0]).toBe('journalctl')
    expect(h.stdout()).not.toContain(KEY)

    h.useRunner(() => Promise.resolve({ code: 1, stdout: '', stderr: '' }))
    expect(await runCli(['logs'], h.io)).toBe(1)
    expect(await runCli(['logs', '--bogus'], h.io)).toBe(2)
  })
})

describe('credentialDefect', () => {
  it.each([
    [' sk-test-0123456789', 'has leading or trailing whitespace'],
    ['sk-test 0123456789', 'contains whitespace'],
    ['sk-test"0123456789', 'contains a quote or backslash'],
    ['sk-test\\0123456789', 'contains a quote or backslash'],
    ['sk-test\u00010123456789', 'contains a control character'],
    ['changeme', 'is a placeholder'],
    ['<your-key>', 'is a placeholder'],
    ['short', 'is shorter than 8 characters'],
    ['sk-test-0123456789abcdef', undefined],
  ])('%j -> %s', (value, expected) => {
    expect(credentialDefect(value)).toBe(expected)
  })
})
