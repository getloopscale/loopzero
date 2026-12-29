/**
 * The first program of the container a repository job runs in. The container has no network: this
 * opens the one way out, clones the repository and gives its place to the coding agent, whose input
 * and output are the container's. Everything said on the way goes to stderr.
 *
 * It is copied into the container by itself, so it imports nothing but Node.
 */
import { spawn } from 'node:child_process'
import { connect, createServer } from 'node:net'
import { dirname, join } from 'node:path'

interface Orders {
  readonly socket: string
  readonly port: number
  readonly repository: string
  readonly branch: string
  readonly goesOn: boolean
  readonly author: { readonly name: string; readonly email: string }
  readonly gitCredential: string
  readonly command: readonly [string, ...string[]]
}

const orders = JSON.parse(process.argv[2] ?? '') as Orders
const { branch, author } = orders
const env = {
  ...process.env,
  PATH: `${join(dirname(process.argv[1] ?? ''), 'bin')}:${process.env.PATH ?? ''}`,
}

/** `speaks`: the program talks to whoever started the container. Any other only reports. */
const run = (command: string, args: readonly string[], speaks: boolean): Promise<number> =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env,
      stdio: speaks ? 'inherit' : ['ignore', process.stderr, 'inherit'],
    })
    child.once('error', reject)
    child.once('exit', (code) => {
      resolve(code ?? 1)
    })
  })

const git = async (...args: string[]): Promise<void> => {
  const code = await run('git', args, false)
  if (code !== 0) process.exit(code)
}

const wayOut = createServer((from) => {
  const to = connect(orders.socket)
  from.pipe(to).pipe(from)
  from.on('error', () => to.destroy()).on('close', () => to.destroy())
  to.on('error', () => from.destroy()).on('close', () => from.destroy())
})
await new Promise<void>((resolve) => wayOut.listen(orders.port, '127.0.0.1', resolve))

await git(
  'config',
  '--global',
  'http.https://github.com/.extraHeader',
  `Authorization: Basic ${orders.gitCredential}`,
)
await git('config', '--global', 'user.name', author.name)
await git('config', '--global', 'user.email', author.email)
const address = `https://github.com/${orders.repository}.git`
await git('clone', '--quiet', '--depth', '50', address, '.')
if (orders.goesOn) {
  const there = `refs/remotes/origin/${branch}`
  await git('fetch', '--quiet', '--depth', '50', 'origin', `+refs/heads/${branch}:${there}`)
  await git('switch', '--quiet', '--create', branch, there)
} else {
  await git('switch', '--quiet', '--create', branch)
}

const [command, ...args] = orders.command
process.exit(await run(command, args, true))
