import { type BuildWakeEngineOptions, type FetchWakeModelOptions, WAKE_CLI } from './wake-assets.js'
import { TalkError } from './talk-error.js'

export interface WakeCliIo {
  readonly stdout: (text: string) => void
  readonly stderr: (text: string) => void
  readonly buildEngine: (options: BuildWakeEngineOptions) => Promise<string>
  readonly fetchModel: (options: FetchWakeModelOptions) => Promise<string>
}

const USAGE = `usage: ${WAKE_CLI} <command>
  ${WAKE_CLI} build-engine [--out <dir>]  build the in-browser keyword spotter with Docker and check it against its pins
  ${WAKE_CLI} fetch-model [--dir <dir>]   download the keyword-spotting model and check it against its pins
`

/** The value of `flag`, `undefined` when absent; `null` when the flag is malformed. */
function option(args: readonly string[], flag: string): string | undefined | null {
  if (args.length === 0) return undefined
  const value = args.at(1)
  if (args.length !== 2 || args[0] !== flag || value === undefined || value.startsWith('-')) {
    return null
  }
  return value
}

/** `loopzero-talk-wake`: builds the wake engine or fetches the wake model. Returns the exit code. */
export async function runWakeCli(argv: readonly string[], io: WakeCliIo): Promise<number> {
  const [command, ...args] = argv
  const usage = (): number => {
    io.stderr(USAGE)
    return 2
  }
  try {
    if (command === 'build-engine') {
      const outDir = option(args, '--out')
      if (outDir === null) return usage()
      const built = await io.buildEngine(outDir === undefined ? {} : { outDir })
      io.stdout(`wake engine built and verified: ${built}\n`)
      return 0
    }
    if (command === 'fetch-model') {
      const dir = option(args, '--dir')
      if (dir === null) return usage()
      const fetched = await io.fetchModel(dir === undefined ? {} : { dir })
      io.stdout(`wake model fetched and verified: ${fetched}\n`)
      return 0
    }
    return usage()
  } catch (error) {
    if (!(error instanceof TalkError)) throw error
    io.stderr(`${WAKE_CLI}: ${error.code}: ${error.message}\n`)
    return 1
  }
}
