#!/usr/bin/env node
/**
 * Stands between LoopClaw and the real Raft CLI in a live test. It runs the CLI named by
 * `RAFT_RECORDER_CLI` with the same arguments, passes stdin, stdout, stderr and the exit code
 * through unchanged, and appends one JSON line per `message resolve` and `message send` to
 * `RAFT_RECORDER_LOG`: the arguments, the text sent on stdin, what the CLI printed, and its exit
 * code. The long-lived `agent bridge` runs unrecorded.
 *
 * The test reads Raft's answer from this record instead of reading the conversation itself: a read
 * made with the agent's login counts as the agent having seen a message, and Raft then sends no
 * wake for it.
 */
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const cli = process.env.RAFT_RECORDER_CLI
const log = process.env.RAFT_RECORDER_LOG
const args = process.argv.slice(2)
const recorded = args.includes('message') && (args.includes('send') || args.includes('resolve'))

const child = spawn(cli, args, { stdio: [recorded ? 'pipe' : 'inherit', recorded ? 'pipe' : 'inherit', recorded ? 'pipe' : 'inherit'] })
if (!recorded) {
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal))
  child.on('close', (code) => process.exit(code ?? 1))
} else {
  let stdin = ''
  let stdout = ''
  let stderr = ''
  process.stdin.on('data', (chunk) => {
    stdin += chunk
    child.stdin.write(chunk)
  })
  process.stdin.on('end', () => child.stdin.end())
  child.stdout.on('data', (chunk) => {
    stdout += chunk
    process.stdout.write(chunk)
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk
    process.stderr.write(chunk)
  })
  child.on('close', (code) => {
    appendFileSync(log, JSON.stringify({ at: Date.now(), args, stdin, stdout, stderr, exit: code }) + '\n')
    process.exit(code ?? 1)
  })
}
