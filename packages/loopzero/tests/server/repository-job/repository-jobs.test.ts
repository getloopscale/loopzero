import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'

import {
  createRepositoryJobs,
  type RepositoryJob,
  RepositoryJobRefusedError,
} from '../../../src/server/repository-job/index.js'

const root = mkdtempSync(join(tmpdir(), 'repository-jobs-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Stands where Docker does: keeps what it was started with, and speaks for the agent inside. */
const DOCKER = `#!${process.execPath}
const fs = require('node:fs')
const args = process.argv.slice(2)
if (args[0] !== 'run') process.exit(0)
const home = args.flatMap((one, at) => (args[at - 1] === '--volume' ? [one.split(':')[0]] : [])).find((one) => one.endsWith('/home'))
const seen = { args, settings: fs.readFileSync(home + '/.agent/key.json', 'utf8'), prompts: [] }
const say = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') say({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  if (method === 'session/new') say({ id, result: { sessionId: 's' } })
  if (method !== 'session/prompt') return
  seen.prompts.push(params.prompt.map((one) => one.text).join(''))
  fs.writeFileSync(process.env.SEEN, JSON.stringify(seen))
  say({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'tool_call', toolCallId: '1', title: 'npm test', status: 'pending' } } })
  if (seen.prompts[0].includes('Never end.')) return
  say({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: seen.prompts[0].includes('Cannot.') && seen.prompts.length > 1 ? 'CANNOT: it has no hours.' : 'Fixed.' } } } })
  say({ id, result: { stopReason: 'end_turn' } })
})
`
writeFileSync(join(root, 'docker'), DOCKER)
chmodSync(join(root, 'docker'), 0o755)

interface Seen {
  args: string[]
  settings: string
  prompts: string[]
}
const seenPath = join(root, 'seen.json')
const seen = () => JSON.parse(readFileSync(seenPath, 'utf8')) as Seen

/** What GitHub answers, by the path asked. */
let gitHub: (path: string) => unknown
beforeEach(() => {
  vi.stubEnv('PATH', [root, process.env.PATH].join(delimiter))
  vi.stubEnv('SEEN', seenPath)
  rmSync(seenPath, { force: true })
  vi.stubGlobal('fetch', (url: string) => Promise.resolve(Response.json(gitHub(url.slice(22)))))
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const dir = join(root, 'jobs')
const jobs = createRepositoryJobs({ dir, image: 'agents:1', branchPrefix: 'bot/' })
const job: RepositoryJob = {
  repository: 'https://github.com/pine/shop',
  task: 'Fix the opening hours.',
  author: { name: 'Scout', email: 'bot@example.com' },
  gitHubToken: () => 'the-github-token',
  agent: {
    command: ['coder', 'acp'],
    env: { CODER_MODEL: 'small' },
    files: { '.agent/key.json': '{"key":"placeholder"}' },
    credentials: [
      {
        host: 'model.example',
        header: 'authorization',
        placeholder: 'placeholder',
        value: () => 'the-model-key',
      },
    ],
  },
}

it('starts the agent with no network and no credential, and leaves nothing behind', async () => {
  gitHub = (path) =>
    path.includes('head=pine') ? [{ html_url: 'https://github.com/pine/shop/pull/7' }] : {}

  expect(await jobs.run(job)).toEqual({
    said: 'Fixed.',
    pullRequest: 'https://github.com/pine/shop/pull/7',
  })

  const { args, settings, prompts } = seen()
  expect(args.join(' ')).toContain('--network none --cap-drop ALL')
  expect(settings).toBe('{"key":"placeholder"}')
  expect(JSON.stringify(seen())).not.toMatch(/the-github-token|the-model-key/)
  expect(prompts[0]).toMatch(
    /^You are in a fresh clone.*open-pull-request.*Fix the opening hours\.$/s,
  )
  const orders = JSON.parse(args.at(-1) ?? '') as { branch: string; goesOn: boolean }
  expect(orders).toMatchObject({
    repository: 'pine/shop',
    goesOn: false,
    command: ['coder', 'acp'],
  })
  expect(orders.branch).toMatch(/^bot\/[\da-f]{8}$/)
  expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([])
})

it('goes on from the branch a job with the same id left', async () => {
  const branches: { ref: string }[] = []
  gitHub = (path) => (path.includes('/matching-refs/') ? branches : [])
  const orders = async () => {
    await jobs.run({ ...job, id: 'call-1' })
    return JSON.parse(seen().args.at(-1) ?? '') as { branch: string; goesOn: boolean }
  }

  const first = await orders()
  expect(first.goesOn).toBe(false)
  branches.push({ ref: `refs/heads/${first.branch}` })
  expect(await orders()).toMatchObject({ branch: first.branch, goesOn: true })
  expect(seen().prompts[0]).toContain('an earlier try at this task was cut short')
})

it('says each step, and stops when told to', async () => {
  gitHub = () => []
  const stop = new AbortController()
  const steps: string[] = []
  const run = jobs.run({
    ...job,
    task: 'Never end.',
    signal: stop.signal,
    onStep: (step) => {
      steps.push(step)
      stop.abort(new Error('The owner stopped it.'))
    },
  })
  await expect(run).rejects.toThrow('The owner stopped it.')
  expect(steps).toEqual(['npm test'])
  expect(readdirSync(dir)).toEqual([])
})

it('has an agent that stopped early go on in the same conversation, until there is a pull request', async () => {
  // Opened in the third turn.
  gitHub = () => (seen().prompts.length < 3 ? [] : [{ html_url: 'the one' }])

  expect(await jobs.run(job)).toEqual({ said: 'Fixed.', pullRequest: 'the one' })

  const { prompts } = seen()
  expect(prompts).toHaveLength(3)
  expect(prompts[1]).toMatch(/no pull request/)
  expect(prompts[1]).not.toContain('fresh clone')
})

it('says when GitHub knows no pull request, whatever the agent says', async () => {
  gitHub = () => []
  expect(await jobs.run(job)).toEqual({ said: 'Fixed.' })
  expect(seen().prompts).toHaveLength(6)
})

it('stops asking an agent that says the task cannot be done', async () => {
  gitHub = () => []
  expect(await jobs.run({ ...job, task: 'Cannot.' })).toEqual({ said: 'CANNOT: it has no hours.' })
  expect(seen().prompts).toHaveLength(2)
})

it('has an agent that pushed nothing to an open pull request go on', async () => {
  const headOf = (sha: string) => ({ ref: 'bot/1a2b3c4d', sha, repo: { full_name: 'pine/shop' } })
  const pushed = () => existsSync(seenPath) && seen().prompts.length > 1
  gitHub = (path) =>
    path.endsWith('/pulls/7')
      ? { state: 'open', head: headOf(pushed() ? 'new' : 'old') }
      : [{ html_url: 'the same one' }]
  expect((await jobs.run({ ...job, pullRequest: 7 })).pullRequest).toBe('the same one')
  expect(seen().prompts).toHaveLength(2)
  expect(seen().prompts[1]).toMatch(/nothing new/)
})

it('goes on with the pull request of an earlier job, on its branch', async () => {
  const head = { ref: 'bot/1a2b3c4d', repo: { full_name: 'pine/shop' } }
  gitHub = (path) =>
    path.endsWith('/pulls/7')
      ? { state: 'open', head: { ...head, sha: existsSync(seenPath) ? 'new' : 'old' } }
      : [{ html_url: 'the same one' }]

  expect((await jobs.run({ ...job, pullRequest: 7 })).pullRequest).toBe('the same one')

  const orders = JSON.parse(seen().args.at(-1) ?? '') as unknown
  expect(orders).toMatchObject({ branch: 'bot/1a2b3c4d', goesOn: true })
})

it('refuses the pull request of a person, before anything starts', async () => {
  const head = { ref: 'main', repo: { full_name: 'pine/shop' } }
  gitHub = () => ({ state: 'open', head })
  await expect(jobs.run({ ...job, pullRequest: 7 })).rejects.toThrow(RepositoryJobRefusedError)
  await expect(jobs.run({ ...job, repository: 'pine' })).rejects.toThrow(
    '"pine" is not a repository',
  )
  expect(existsSync(seenPath)).toBe(false)
})

it('keeps the files of the agent inside its home', async () => {
  gitHub = () => []
  const agent = { ...job.agent, files: { '../../outside': 'x' } }
  await expect(jobs.run({ ...job, agent })).rejects.toThrow('outside the home')
  expect(existsSync(join(dir, 'outside'))).toBe(false)
})
