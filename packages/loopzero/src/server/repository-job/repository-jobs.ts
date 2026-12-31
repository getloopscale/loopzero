/* eslint-disable security/detect-non-literal-fs-filename -- every path is built here, under the folder the app gave and a random name; `writeHome` checks the ones an agent names. */
import { createHash, randomBytes } from 'node:crypto'
import { chmod, copyFile, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { rootCertificates } from 'node:tls'
import { fileURLToPath } from 'node:url'

import {
  type CredentialRule,
  removeSandboxContainers,
  startEgressProxy,
} from 'loopzero-sdk/sandbox'
import { z } from 'zod'

import { processSlot } from '../../core/process-singleton.js'
import { createACPTool } from '../agent/acp-tool.js'

import {
  branchToContinue,
  mayUseApi,
  mayUseGit,
  type PullRequestTarget,
  repositoryOf,
} from './github-access.js'

/** Where a build finds its dependencies, for a job that names no hosts of its own. */
export const PACKAGE_HOSTS: readonly string[] = [
  'registry.npmjs.org',
  'pypi.org',
  'files.pythonhosted.org',
]

const DEFAULT_TIMEOUT_MS = 45 * 60_000
const PROXY_PORT = 3128
const LABEL = 'loopzero-repository-job'
const BASIC = 'loopzero-github-basic'
const BEARER = 'loopzero-github-bearer'

const DO_IT =
  'Do the task, run the tests that cover it, and commit. Then push the branch with "git push -u origin HEAD"'
const ALONE =
  'You can push to this branch only. Nobody can answer questions while you work, so decide and say what you decided.'
const NEW_WORK = `You are in a fresh clone of the repository, on a new branch made for this work. ${DO_IT} and open a pull request with:

  open-pull-request "<title>" "<description>"

The description says what changed and what you ran to check it. ${ALONE} If the task cannot be done, do not open a pull request, and say why.`
const MORE_WORK = `You are in a fresh clone of the repository, on the branch of a pull request that is open. "git log origin/HEAD.." shows what it has. ${DO_IT}, which updates the pull request. Do not open another one, and do not rewrite its commits. ${ALONE} If the task cannot be done, do not push, and say why.`
const CUT_SHORT = `You are in a fresh clone of the repository, on a branch where an earlier try at this task was cut short. "git log origin/HEAD.." shows what it left. Do only what is missing, run the tests that cover it, commit, and push the branch with "git push -u origin HEAD". If the branch has no pull request yet, open one with:

  open-pull-request "<title>" "<description>"

The description says what changed and what you ran to check it. ${ALONE}`

/** A model can end its turn right after it says what it will do next. */
const MOST_REMINDERS = 5
const GIVES_UP = 'CANNOT:'
const goOn = (
  missing: string,
) => `You ended your turn, and GitHub shows ${missing}. Your changes are still in this folder. Go on from where you are and finish: what is left of the task, the tests, the commit, the push and the pull request. Do it now instead of saying that you will.

If it cannot be done, or there is nothing to change, answer with "${GIVES_UP}" and the reason.`

export interface RepositoryJobsOptions {
  /** A folder that only these jobs use. Docker has to find it at the same path. */
  readonly dir: string
  /** The image a job runs in. It has the coding agent, git and Node 22 or newer. */
  readonly image: string
  /** What the branches of these jobs start with, such as `mybot/`. */
  readonly branchPrefix: string
}

/** A coding agent that speaks the Agent Client Protocol on its input and output. */
export interface RepositoryAgent {
  /** How the image starts it, such as `['lpzcode', 'acp']`. */
  readonly command: readonly [string, ...string[]]
  /** What it needs in its environment. It never holds a real credential: see `credentials`. */
  readonly env?: Readonly<Record<string, string>>
  /** Files of its home, by relative path, such as the settings that carry a placeholder key. */
  readonly files?: Readonly<Record<string, string>>
  /** The access to its model, which the proxy adds to the requests each rule permits. */
  readonly credentials: readonly CredentialRule[]
}

export interface RepositoryJob {
  /** A repository on GitHub, as `owner/name` or its address. */
  readonly repository: string
  /** What to change and how to know it is right. The agent sees nothing else. */
  readonly task: string
  /** Go on with this pull request, which an earlier job opened, instead of opening one. */
  readonly pullRequest?: number
  /**
   * Names the job, such as the id of the tool call that asked for it. A job run again with the same id
   * goes on from the branch the first one pushed, so work a crash cut short ends in one pull request.
   */
  readonly id?: string
  /** Signs the commits. */
  readonly author: { readonly name: string; readonly email: string }
  readonly agent: RepositoryAgent
  /** Read before each use, so a token that is renewed keeps working. It stays out of the container. */
  readonly gitHubToken: () => string | Promise<string>
  /** Other hosts the job may reach on port 443. Defaults to {@link PACKAGE_HOSTS}. */
  readonly hosts?: readonly string[]
  /** How long one turn of the agent may take. After that long, no other turn starts. Defaults to 45 minutes. */
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  /** Hears what the agent is doing, in the words it gives each step, such as a command it runs. */
  readonly onStep?: (step: string) => void
}

export interface RepositoryJobResult {
  /** What the agent said at the end. */
  readonly said: string
  /** The address of the pull request, from GitHub and not from the agent. Absent when there is none. */
  readonly pullRequest?: string
}

export interface RepositoryJobs {
  run(job: RepositoryJob): Promise<RepositoryJobResult>
  /** Ends what a process that died in the middle of a job left. The first `run` does it too. */
  clear(): Promise<void>
}

/** The job asks for something these jobs never do. Nothing was started. */
export class RepositoryJobRefusedError extends Error {
  override readonly name = 'RepositoryJobRefusedError'
}

/**
 * Has a coding agent change a repository on GitHub, in a container of its own, and answer with a pull
 * request. The container has no network but a proxy, which adds the GitHub and model access to the
 * requests a job may make: reads of its one repository, a push to its one branch, a pull request from
 * it, and what the rules of the agent permit. What runs in there never holds a credential.
 */
export function createRepositoryJobs(options: RepositoryJobsOptions): RepositoryJobs {
  const dir = resolve(options.dir)
  const label = createHash('sha256').update(dir).digest('hex').slice(0, 16)
  // Per process and folder: a second instance must not clear the jobs of the first.
  const cleared = processSlot<Promise<void>>(`repository-jobs:${label}`)
  const clear = (): Promise<void> => {
    const known = cleared.get()
    if (known !== undefined) return known
    const now = (async () => {
      await removeSandboxContainers({ [LABEL]: label }, { includeRunning: true })
      await rm(dir, { recursive: true, force: true })
    })()
    cleared.set(now)
    // One that failed, such as with Docker off, is tried again by the next job.
    now.catch(() => {
      cleared.set(undefined)
    })
    return now
  }

  return {
    clear,
    async run(job) {
      const repository = repositoryOf(job.repository)
      if (repository === undefined) {
        throw new RepositoryJobRefusedError(`"${job.repository}" is not a repository on GitHub.`)
      }
      const start = await startOf(job, repository, options.branchPrefix)
      const { branch } = start
      await clear()
      const said = await runInContainer(job, { repository, ...start }, { ...options, dir, label })
      const pullRequest = await pullRequestFrom({ repository, branch }, await job.gitHubToken())
      return { said, ...(pullRequest === undefined ? {} : { pullRequest }) }
    },
  }
}

/** Where a job starts from, and what it is told first. */
interface Start {
  readonly branch: string
  /** The branch is on GitHub already. */
  readonly goesOn: boolean
  readonly briefing: string
  /** The commit the pull request to go on with was at. */
  readonly from?: string
}

async function startOf(job: RepositoryJob, repository: string, prefix: string): Promise<Start> {
  const { pullRequest, id } = job
  if (pullRequest === undefined) {
    if (id === undefined) {
      const branch = `${prefix}${randomBytes(4).toString('hex')}`
      return { branch, goesOn: false, briefing: NEW_WORK }
    }
    const name = createHash('sha256').update(`${repository.toLowerCase()} ${id}`).digest('hex')
    const branch = `${prefix}${name.slice(0, 8)}`
    // A list of what starts with the name, and empty where a single branch would answer 404.
    const refs = await gitHub(
      `/repos/${repository}/git/matching-refs/heads/${branch}`,
      await job.gitHubToken(),
    )
    const goesOn = z.array(z.object({ ref: z.string() })).parse(refs).length > 0
    return { branch, goesOn, briefing: goesOn ? CUT_SHORT : NEW_WORK }
  }
  const path = `/repos/${repository}/pulls/${String(pullRequest)}`
  const pull = await gitHub(path, await job.gitHubToken())
  const branch = branchToContinue(pull, repository, prefix)
  if (branch === undefined) {
    throw new RepositoryJobRefusedError(
      `Pull request ${String(pullRequest)} is not open, or was not opened by one of these jobs.`,
    )
  }
  return { branch, goesOn: true, briefing: MORE_WORK, from: headOf(pull) }
}

const headOf = (pull: unknown): string | undefined =>
  z.object({ head: z.object({ sha: z.string() }) }).safeParse(pull).data?.head.sha

/** What GitHub does not show yet of a job, in words for the agent. */
async function missingOf(
  job: RepositoryJob,
  target: PullRequestTarget & Pick<Start, 'from'>,
): Promise<string | undefined> {
  const token = await job.gitHubToken()
  if (job.pullRequest === undefined) {
    const opened = await pullRequestFrom(target, token)
    return opened === undefined ? 'no pull request from your branch' : undefined
  }
  const path = `/repos/${target.repository}/pulls/${String(job.pullRequest)}`
  const now = headOf(await gitHub(path, token))
  return now === target.from ? 'nothing new on the branch of the pull request' : undefined
}

async function pullRequestFrom(
  { repository, branch }: PullRequestTarget,
  token: string,
): Promise<string | undefined> {
  const [owner = ''] = repository.split('/')
  const query = new URLSearchParams({ head: `${owner}:${branch}`, state: 'all' })
  const found = await gitHub(`/repos/${repository}/pulls?${query.toString()}`, token)
  return z.array(z.object({ html_url: z.string() })).parse(found)[0]?.html_url
}

async function gitHub(path: string, token: string): Promise<unknown> {
  const answer = await fetch(`https://api.github.com${path}`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
  })
  if (!answer.ok) {
    throw new Error(`GitHub answered ${String(answer.status)} to GET ${path.replace(/\?.*/, '')}.`)
  }
  return answer.json()
}

interface Place {
  readonly dir: string
  readonly image: string
  readonly label: string
}

/** Tells the agent to go on for as long as something is missing, it does not give up, and time is left. */
async function untilDone(
  first: string,
  tell: (message: string) => Promise<string>,
  missing: () => Promise<string | undefined>,
  last: number,
): Promise<string> {
  let said = await tell(first)
  for (let reminders = 0; reminders < MOST_REMINDERS && Date.now() < last; reminders += 1) {
    if (said.trimStart().startsWith(GIVES_UP)) return said
    const left = await missing()
    if (left === undefined) return said
    said = await tell(goOn(left))
  }
  return said
}

async function runInContainer(
  job: RepositoryJob,
  { repository, branch, goesOn, briefing, from }: Start & PullRequestTarget,
  place: Place,
): Promise<string> {
  const id = randomBytes(6).toString('hex')
  const folder = join(place.dir, id)
  const exit = join(folder, 'exit')
  const home = join(folder, 'home')
  const work = join(folder, 'work')
  try {
    for (const one of [join(exit, 'bin'), home, work]) {
      await mkdir(one, { recursive: true, mode: 0o700 })
    }
    await writeHome(home, job.agent.files ?? {})
    await writePrograms(exit)
    const credentials = [...job.agent.credentials, ...gitHubRules(job, { repository, branch })]
    const hosts = new Set([...credentials.map((one) => one.host), ...(job.hosts ?? PACKAGE_HOSTS)])
    const socketPath = join(exit, 'proxy.sock')
    const proxy = await startEgressProxy({
      allow: [...hosts].map((host) => ({ host, ports: [443] })),
      credentials,
      socketPath,
    })
    const timeoutMs = job.timeoutMs ?? DEFAULT_TIMEOUT_MS
    const last = Date.now() + timeoutMs
    try {
      const authorities = join(exit, 'ca.pem')
      await writeFile(authorities, [...rootCertificates, proxy.caCertPem ?? ''].join('\n'))
      const agent = createACPTool({
        name: 'repository_job',
        description: 'The coding agent of a repository job',
        command: 'docker',
        args: [
          ...['run', '--rm', '--interactive', '--init', '--name', `${LABEL}-${id}`],
          ...['--label', `${LABEL}=${place.label}`],
          ...['--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'],
          ...['--memory', '3g', '--pids-limit', '512'],
          ...[
            '--user',
            `${String(process.getuid?.() ?? 1000)}:${String(process.getgid?.() ?? 1000)}`,
          ],
          ...['--volume', `${exit}:${exit}:ro`, '--volume', `${home}:${home}`],
          ...['--volume', `${work}:${work}`, '--workdir', work],
          ...environmentOf(job, home, authorities).flatMap((one) => ['--env', one]),
          ...['--entrypoint', 'node', place.image, join(exit, 'enter-container.mjs')],
          JSON.stringify({
            socket: socketPath,
            port: PROXY_PORT,
            repository,
            branch,
            goesOn,
            author: job.author,
            gitCredential: BASIC,
            command: job.agent.command,
          }),
        ],
        cwd: work,
        timeoutMs,
        persistSession: true,
        // The container is the limit of what a command can do, and the proxy of what can leave it.
        onPermissionRequest: () => ({ granted: true }),
        onUpdate: ({ sessionUpdate, title }) => {
          if (sessionUpdate === 'tool_call' && typeof title === 'string') job.onStep?.(title)
        },
      })
      const tell = async (message: string): Promise<string> => {
        const said = await agent.handler({ message }, job.signal && { signal: job.signal })
        return typeof said === 'string' ? said : JSON.stringify(said)
      }
      try {
        const first = `${briefing}\n\nThe task:\n${job.task}`
        return await untilDone(
          first,
          tell,
          () => missingOf(job, { repository, branch, from }),
          last,
        )
      } finally {
        await agent.close()
      }
    } finally {
      await proxy.close()
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

async function writeHome(home: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const path = resolve(home, name)
    if (relative(home, path).split(sep)[0] === '..') {
      throw new RepositoryJobRefusedError(`"${name}" is outside the home of the agent.`)
    }
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, content, { mode: 0o600 })
  }
}

/** The two programs a job uses, so the image needs nothing of ours. */
async function writePrograms(exit: string): Promise<void> {
  // `.js` in the published package, and `.ts` where this file runs from its source.
  const extension = extname(fileURLToPath(import.meta.url))
  for (const name of ['enter-container', 'open-pull-request']) {
    const program = fileURLToPath(new URL(`./${name}${extension}`, import.meta.url))
    await copyFile(program, join(exit, `${name}.mjs`))
  }
  const command = join(exit, 'bin', 'open-pull-request')
  await writeFile(command, `#!/bin/sh\nexec node '${join(exit, 'open-pull-request.mjs')}' "$@"\n`)
  await chmod(command, 0o755)
}

function gitHubRules(job: RepositoryJob, target: PullRequestTarget): CredentialRule[] {
  return [
    {
      host: 'github.com',
      header: 'authorization',
      placeholder: BASIC,
      permit: mayUseGit(target),
      value: async () =>
        Buffer.from(`x-access-token:${await job.gitHubToken()}`).toString('base64'),
    },
    {
      host: 'api.github.com',
      header: 'authorization',
      placeholder: BEARER,
      permit: mayUseApi(target),
      value: job.gitHubToken,
    },
  ]
}

function environmentOf(job: RepositoryJob, home: string, authorities: string): string[] {
  const wayOut = `http://127.0.0.1:${String(PROXY_PORT)}`
  const env = {
    ...job.agent.env,
    HOME: home,
    HTTPS_PROXY: wayOut,
    https_proxy: wayOut,
    NODE_USE_ENV_PROXY: '1',
    NODE_NO_WARNINGS: '1',
    NODE_EXTRA_CA_CERTS: authorities,
    GIT_SSL_CAINFO: authorities,
    SSL_CERT_FILE: authorities,
    GITHUB_BEARER: BEARER,
  }
  return Object.entries(env).map(([key, value]) => `${key}=${value}`)
}
