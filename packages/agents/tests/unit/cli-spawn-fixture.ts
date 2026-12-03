import { spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'

import type { SshSpawn } from '../../src/sandbox-backends/ssh-sandbox.js'

/** One recorded client start: the binary, its argv and the options it was given. */
export interface SpawnCall {
  readonly bin: string
  readonly args: readonly string[]
  readonly options: SpawnOptions
}

/** What a scripted CLI answers: its stdout, stderr and exit status. */
export interface CliAnswer {
  readonly stdout?: string
  readonly stderr?: string
  readonly code?: number
}

/** A real child that prints `answer` and exits with its status, so the backend reads real streams. */
export function answering(answer: CliAnswer, options: SpawnOptions): ChildProcess {
  return spawn(
    '/bin/sh',
    [
      '-c',
      'printf %s "$1"; printf %s "$2" >&2; exit "$3"',
      'cli',
      answer.stdout ?? '',
      answer.stderr ?? '',
      String(answer.code ?? 0),
    ],
    { stdio: options.stdio ?? 'pipe' },
  )
}

function isChild(answer: CliAnswer | ChildProcess): answer is ChildProcess {
  return 'kill' in answer
}

/**
 * A spawn that records every call and hands it to `respond`, which either returns an answer to
 * print or starts the real child itself (to run a "remote" command on this machine).
 */
export function scriptedSpawn(respond: (call: SpawnCall) => CliAnswer | ChildProcess): {
  readonly spawn: SshSpawn
  readonly calls: SpawnCall[]
} {
  const calls: SpawnCall[] = []
  const fake: SshSpawn = (bin, args, options) => {
    const call = { bin, args: [...args], options }
    calls.push(call)
    const answer = respond(call)
    return isChild(answer) ? answer : answering(answer, options)
  }
  return { spawn: fake, calls }
}
