import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const TSX_LOADER = import.meta.resolve('tsx')
const INSTANCE = join(import.meta.dirname, 'chat-instance.ts')

export interface ChatPaths {
  readonly state: string
  readonly workspace: string
  readonly home: string
}

export interface ChatProcessOptions {
  /** Each text is one Telegram DM from `sender`, an owner of the instance. */
  readonly texts: readonly string[]
  readonly sender: string
  /** Settings `chat-instance.ts` passes on to the instance, such as LOOPCLAW_MEMORY. */
  readonly env?: Readonly<Record<string, string>>
  /** Runs on the empty directories before the instance starts: the place to write workspace files. */
  readonly prepare?: (paths: ChatPaths) => void
  /** Settings that name a path inside the directories the call creates; they win over `env`. */
  readonly envFor?: (paths: ChatPaths) => Readonly<Record<string, string>>
}

/**
 * Runs `chat-instance.ts` in a process of its own for the checks of one file, on directories it
 * creates and removes. `chat` resolves to the instance's replies, one per text; `cleanup` goes in
 * `afterAll`.
 */
export function chatProcesses(label: string): {
  chat(options: ChatProcessOptions): Promise<string[]>
  cleanup(): void
} {
  const roots: string[] = []
  const children: ChildProcess[] = []
  return {
    cleanup() {
      for (const child of children.splice(0)) if (child.exitCode === null) child.kill('SIGKILL')
      for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
    },
    chat(options) {
      const root = mkdtempSync(join(tmpdir(), `loopclaw-live-${label}-`))
      roots.push(root)
      const paths: ChatPaths = {
        state: join(root, 'state'),
        workspace: join(root, 'workspace'),
        home: join(root, 'home'),
      }
      for (const path of Object.values(paths)) mkdirSync(path)
      options.prepare?.(paths)
      const child = spawn(
        process.execPath,
        [
          '--import',
          TSX_LOADER,
          INSTANCE,
          paths.workspace,
          paths.state,
          ...options.texts.map((text) => `${options.sender}=${text}`),
        ],
        {
          env: {
            PATH: process.env.PATH,
            HOME: paths.home,
            XDG_CONFIG_HOME: join(root, 'config'),
            LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
            LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
            OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
            ...options.env,
          ...options.envFor?.(paths),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      children.push(child)
      let out = ''
      let err = ''
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()))
      child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()))
      return new Promise((resolve, reject) =>
        child.once('exit', (code) =>
          code === 0
            ? resolve(JSON.parse(out.trim().split('\n').at(-1)!) as string[])
            : reject(new Error(`the instance exited ${String(code)}: ${err}`)),
        ),
      )
    },
  }
}

/** Fails a live check that was asked to run without a model, where skipping would read as a pass. */
export function requireLiveModel(): void {
  if (
    !process.env.LOOPCLAW_MODEL ||
    !(process.env.LOOPZERO_API_KEY || process.env.OPENROUTER_API_KEY)
  ) {
    throw new Error(
      'LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY',
    )
  }
}
