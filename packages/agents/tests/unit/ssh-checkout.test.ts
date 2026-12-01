import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { openSshCheckout, SshCheckoutError } from '../../src/sandbox-backends/ssh-checkout.js'
import type { SshSpawn, SshTarget } from '../../src/sandbox-backends/ssh-sandbox.js'

/** Runs the remote command `ssh` would carry in a local shell: this machine plays the remote host. */
const localHost: SshSpawn = (_command, args, options) =>
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the local shell plays the remote host's sh
  spawn('sh', ['-c', args.at(-1)!], options)

function git(cwd: string, ...args: string[]): string {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- test fixture uses the system git, as the host would
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
  })
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ssh-checkout-'))
  const repo = join(root, 'repo')
  git(root, 'init', '-q', repo)
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'init')
  const bundle = join(root, 'in.bundle')
  git(repo, 'bundle', 'create', '-q', bundle, 'HEAD')
  const key = join(root, 'key')
  writeFileSync(key, 'not a real key')
  const remote = join(root, 'remote')
  mkdirSync(remote)
  const target: SshTarget = {
    host: 'worker.example',
    user: 'agent',
    identityFile: key,
    remoteWorkDir: remote,
  }
  return { root, repo, remote, target, bundle: readFileSync(bundle) }
}

describe('openSshCheckout', () => {
  it('clones the bundle into a fresh directory on the host, commits there and bundles the result back', async () => {
    const { root, repo, remote, target, bundle } = fixture()
    const checkout = await openSshCheckout(target, { id: 'task-1', bundle, spawn: localHost })
    expect(checkout.path.startsWith(`${remote}/loopzero-checkout-task-1-`)).toBe(true)
    expect(checkout.target.remoteWorkDir).toBe(checkout.path)
    writeFileSync(join(checkout.path, 'b.txt'), 'two\n')
    await checkout.git(['add', '-A'])
    await checkout.git(['commit', '-q', '-m', 'work'])
    const out = join(root, 'out.bundle')
    writeFileSync(out, await checkout.exportBundle())
    git(repo, 'fetch', '-q', out, 'HEAD:refs/heads/task/1')
    expect(git(repo, 'show', 'task/1:b.txt')).toBe('two\n')
    await checkout.dispose()
    expect(readdirSync(remote)).toEqual([])
  })

  it('throws a typed error naming the git step that failed', async () => {
    const { target, bundle } = fixture()
    const checkout = await openSshCheckout(target, { id: 'task-2', bundle, spawn: localHost })
    const failure = await checkout
      .git(['checkout', 'no-such-branch'])
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(SshCheckoutError)
    expect(failure).toMatchObject({
      step: 'git',
      message: expect.stringContaining('no-such-branch'),
    })
    await checkout.dispose()
  })

  it('refuses a bundle that is not one, and an unsafe id, leaving nothing behind', async () => {
    const { target, remote } = fixture()
    await expect(
      openSshCheckout(target, { id: 'task-3', bundle: Buffer.from('garbage'), spawn: localHost }),
    ).rejects.toMatchObject({ step: 'provision' })
    await expect(
      openSshCheckout(target, { id: '../escape', bundle: Buffer.from(''), spawn: localHost }),
    ).rejects.toThrow(/unsafe checkout id/)
    expect(readdirSync(remote)).toEqual([])
  })

  it('runs the repository environment recipe in the remote checkout, over ssh', async () => {
    const { repo, target } = fixture()
    mkdirSync(join(repo, '.loopclaw'), { recursive: true })
    writeFileSync(join(repo, '.loopclaw', 'worktree-setup.sh'), 'echo ready > env-ready.txt\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'setup script')
    const bundleFile = join(repo, '..', 'with-setup.bundle')
    git(repo, 'bundle', 'create', '-q', bundleFile, 'HEAD')
    const sent: string[] = []
    const recording: SshSpawn = (command, args, options) => {
      sent.push(args.at(-1)!)
      return localHost(command, args, options)
    }
    const checkout = await openSshCheckout(target, {
      id: 'task-4',
      bundle: readFileSync(bundleFile),
      spawn: recording,
    })
    const recipe = await checkout.prepareEnvironment({
      setupScripts: ['.loopclaw/worktree-setup.sh'],
    })
    expect(recipe?.source).toBe('.loopclaw/worktree-setup.sh')
    expect(readFileSync(join(checkout.path, 'env-ready.txt'), 'utf8')).toBe('ready\n')
    // Detection and the script both went over the ssh connection, not this machine's file system.
    expect(
      sent.some((command) => command.includes('worktree-setup.sh') && command.includes('test -e')),
    ).toBe(true)
    expect(sent.some((command) => command.includes("'sh' '.loopclaw/worktree-setup.sh'"))).toBe(
      true,
    )
    await checkout.dispose()
  })

  it('names the recipe stage that failed on the host', async () => {
    const { repo, target } = fixture()
    writeFileSync(
      join(repo, '.devcontainer.json'),
      JSON.stringify({ postCreateCommand: 'echo broken >&2; exit 3' }),
    )
    git(repo, 'add', '.')
    git(repo, 'commit', '-q', '-m', 'devcontainer')
    const bundleFile = join(repo, '..', 'with-devcontainer.bundle')
    git(repo, 'bundle', 'create', '-q', bundleFile, 'HEAD')
    const checkout = await openSshCheckout(target, {
      id: 'task-5',
      bundle: readFileSync(bundleFile),
      spawn: localHost,
    })
    await expect(checkout.prepareEnvironment()).rejects.toMatchObject({
      name: 'WorkspaceRecipeError',
      stage: 'postCreateCommand',
      message: expect.stringContaining('broken'),
    })
    await checkout.dispose()
  })
})
