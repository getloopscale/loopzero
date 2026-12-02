#!/usr/bin/env node
import { parseRemoteCli, runRemoteCli } from './cli-commands.js'

try {
  process.exitCode = await runRemoteCli(parseRemoteCli(process.argv.slice(2)), (line) =>
    process.stdout.write(`${line}\n`),
  )
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
