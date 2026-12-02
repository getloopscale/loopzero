#!/usr/bin/env node
import { buildWakeEngine, fetchWakeModel } from './wake-assets.js'
import { runWakeCli } from './wake-cli.js'

runWakeCli(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  buildEngine: buildWakeEngine,
  fetchModel: fetchWakeModel,
})
  .then((code) => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `loopzero-talk-wake: ${error instanceof Error ? error.stack : String(error)}\n`,
    )
    process.exitCode = 1
  })
