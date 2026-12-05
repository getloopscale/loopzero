import 'reflect-metadata'

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { adapterBuilders } from '../src/channels/adapter-factory.js'
import { startChannelLoop } from '../src/channels/channel-loop.js'
import type { ChannelLoop } from '../src/channels/channel-loop.js'
import { resolvePlatforms } from '../src/channels/platforms.js'
import { waitFor } from './fakes.js'

let loop: ChannelLoop | undefined
afterEach(async () => {
  await loop?.stopAll()
  loop = undefined
})

/**
 * A stand-in for the `raft` CLI, run as a real child process. `agent bridge` posts one content-free
 * wake hint for `#room-7` to the endpoint LoopClaw gave it, with the token from `RAFT_CHANNEL_TOKEN`,
 * and stays up; `message send --target <target> --json` appends the target and its stdin to a file
 * and prints the id Raft would.
 */
function fakeRaftCli(): { readonly path: string; readonly replies: () => string } {
  const dir = mkdtempSync(join(tmpdir(), 'raft-'))
  const path = join(dir, 'raft')
  const out = join(dir, 'replies.txt')
  writeFileSync(
    path,
    `#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'agent' && args[1] === 'bridge') {
  const endpoint = args[args.indexOf('--wake-channel-endpoint') + 1]
  const wake = async () => {
    for (let attempt = 0; attempt < 50; attempt++) {
      try {
        const answer = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-raft-bridge-token': process.env.RAFT_CHANNEL_TOKEN },
          body: JSON.stringify({ eventId: 'w1', target: '#room-7' }),
        })
        if (answer.ok) return
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  void wake()
  setTimeout(() => undefined, 30_000)
} else if (args[0] === 'message' && args[1] === 'send') {
  let text = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => (text += chunk))
  process.stdin.on('end', () => {
    appendFileSync(${JSON.stringify(out)}, 'to=' + args[args.indexOf('--target') + 1] + '\\n' + text + '\\n')
    process.stdout.write(JSON.stringify({ id: 'm1' }))
  })
}
`,
  )
  chmodSync(path, 0o755)
  return { path, replies: () => { try { return readFileSync(out, 'utf8') } catch { return '' } } }
}

describe('raft', () => {
  it('runs only when enabled, with no secret to mask', () => {
    expect(resolvePlatforms({}).configured.map((entry) => entry.platform)).not.toContain('raft')
    expect(resolvePlatforms({}).skipped).toContainEqual({ platform: 'raft', missing: ['LOOPCLAW_RAFT_ENABLED'] })
    const resolved = resolvePlatforms({ LOOPCLAW_RAFT_ENABLED: '1' })
    expect(resolved.configured).toEqual([{ platform: 'raft', settings: {} }])
    expect(resolved.secrets).toEqual([])
    expect(resolvePlatforms({ LOOPCLAW_RAFT_ENABLED: '1', LOOPCLAW_RAFT_CLI_PATH: ' /bin/raft ' }).configured).toEqual([
      { platform: 'raft', settings: { command: '/bin/raft' } },
    ])
  })

  it('replies in Raft to an agent woken from Raft', async () => {
    const cli = fakeRaftCli()
    const resolved = resolvePlatforms({ LOOPCLAW_RAFT_ENABLED: '1', LOOPCLAW_RAFT_CLI_PATH: cli.path })
    loop = startChannelLoop({
      platforms: adapterBuilders(resolved.configured),
      handler: async (event, ctx) => void (await ctx.reply(`echo: ${event.text}`)),
      secrets: resolved.secrets,
      write: () => undefined,
    })
    await loop.ready
    expect(loop.failed).toEqual([])

    await waitFor(() => cli.replies().includes('echo: Raft wake hint received'), 5000, 'the reply through `raft message send`')
    expect(cli.replies()).toContain('to=#room-7')
  })
})
