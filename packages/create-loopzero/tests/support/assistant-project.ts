import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { scaffold } from '../../src/index.js'

const REPO = resolve(fileURLToPath(new URL('../../../..', import.meta.url)))
const HOST_DIR = join(REPO, 'packages/host')
const AGENTS_DIR = join(REPO, 'packages/agents')
/** LoopClaw depends on every package the template names, so its install is where the copies are. */
const INSTALLED = join(REPO, 'apps/loopclaw/node_modules')
const FROM_INSTALL = [
  'loopzero-gateway',
  'loopzero-gateway-agent',
  'loopzero-gateway-telegram',
  'loopzero-presenter',
  'loopzero-sdk',
  'grammy',
]

/** Whether the workspace is built and installed far enough to run a scaffolded assistant from it. */
export const canRunAssistant =
  existsSync(join(HOST_DIR, 'dist/web-chat/index.js')) &&
  existsSync(join(AGENTS_DIR, 'dist/tools.js')) &&
  FROM_INSTALL.every((name) => existsSync(join(INSTALLED, name)))

export interface AssistantProject {
  readonly root: string
  readonly dir: string
  readonly configPath: string
  readonly stateDir: string
  readonly env: NodeJS.ProcessEnv
  /** Runs `node main.mjs <args>` to its end and returns what it printed. */
  main(args: readonly string[], extraEnv?: NodeJS.ProcessEnv): string
  /** Starts `node main.mjs` and resolves once it printed its start line. */
  start(): Promise<RunningAssistant>
  /** The value of one line of the config file. */
  setting(suffix: string): string
}

export interface RunningAssistant {
  readonly port: number
  readonly output: () => string
  /** Posts one message to the web chat and returns the status and the whole answer. */
  ask(chatId: string, message: string, token?: string): Promise<{ status: number; text: string }>
  /** Sends SIGTERM and resolves with the exit code. */
  stop(): Promise<number | null>
}

/**
 * Scaffolds `--preset=assistant` into a temp directory and links its dependencies from the
 * workspace: `loopzero-host` and `loopzero-agents` from their packages, the rest from LoopClaw's
 * install. Nothing is fetched from a registry.
 */
export function assistantProject(name: string): AssistantProject {
  const root = mkdtempSync(join(tmpdir(), 'clz-assistant-'))
  const dir = join(root, name)
  scaffold(dir, name, 'default', { assistantPreset: true })
  mkdirSync(join(dir, 'node_modules'))
  symlinkSync(HOST_DIR, join(dir, 'node_modules/loopzero-host'))
  symlinkSync(AGENTS_DIR, join(dir, 'node_modules/loopzero-agents'))
  for (const dependency of FROM_INSTALL) {
    symlinkSync(realpathSync(join(INSTALLED, dependency)), join(dir, 'node_modules', dependency))
  }
  const prefix = name.toUpperCase().replaceAll('-', '_')
  const configPath = join(root, 'config', `${name}.env`)
  const stateDir = join(root, 'state')
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: join(root, 'home'),
    [`${prefix}_CONFIG`]: configPath,
    [`${prefix}_STATE_DIR`]: stateDir,
  }
  const setting = (suffix: string): string => {
    const key = `${prefix}_${suffix}=`
    const line = readFileSync(configPath, 'utf-8')
      .split('\n')
      .find((candidate) => candidate.startsWith(key))
    if (line === undefined) throw new Error(`the config file has no ${key.slice(0, -1)}`)
    return line.slice(key.length).replace(/^"|"$/g, '')
  }

  const start = async (): Promise<RunningAssistant> => {
    const child: ChildProcess = spawn(process.execPath, ['main.mjs'], {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let printed = ''
    const collect = (chunk: Buffer): void => {
      printed += chunk.toString()
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    await new Promise<void>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', (code) => {
        reject(new Error(`exited with ${String(code)} before it started:\n${printed}`))
      })
      child.stdout?.on('data', () => {
        if (printed.includes(' started (')) resolve()
      })
    })
    const port = Number(/web chat: http:\/\/127\.0\.0\.1:(\d+)\//.exec(printed)?.[1])
    const defaultToken = setting('WEBCHAT_TOKEN')
    return {
      port,
      output: () => printed,
      ask: async (chatId, message, token = defaultToken) => {
        const response = await fetch(`http://127.0.0.1:${String(port)}/chat`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ message, chatId }),
        })
        return { status: response.status, text: await response.text() }
      },
      stop: () => {
        const exited = new Promise<number | null>((resolve) => {
          child.once('exit', (code) => {
            resolve(code)
          })
        })
        child.kill('SIGTERM')
        return exited
      },
    }
  }

  return {
    root,
    dir,
    configPath,
    stateDir,
    env,
    setting,
    start,
    main: (args, extraEnv = {}) =>
      execFileSync(process.execPath, ['main.mjs', ...args], {
        cwd: dir,
        env: { ...env, ...extraEnv },
        encoding: 'utf-8',
      }),
  }
}
