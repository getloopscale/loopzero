import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

/**
 * `install.sh` (B-374, T2.2) run in a scratch checkout with `PATH` restricted to recording stubs of
 * `node`, `git`, `corepack` and `pnpm` plus the few system tools a shell script needs, so nothing
 * touches the network or the real checkout. The clean-machine run is the container check (T5.2).
 */
const APP_DIR = fileURLToPath(new URL('..', import.meta.url))
const INSTALL = join(APP_DIR, 'install.sh')
const README = join(APP_DIR, 'README.md')
const SYSTEM_TOOLS = ['bash', 'sh', 'dirname', 'mkdir', 'chmod', 'mv', 'cat', 'rm', 'env', 'tar', 'gzip', 'sha256sum', 'mktemp']

const scratch: string[] = []

afterEach(() => scratch.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

type Stub = 'node' | 'git' | 'corepack' | 'pnpm' | 'uname' | 'curl'

interface Machine {
  readonly root: string
  readonly checkout: string
  readonly home: string
  readonly binDir: string
  readonly shimDir: string
  readonly records: string
  readonly path: string
}

const RECORD = 'printf "%s\\n" "$@" >> "$RECORD_DIR/$(basename "$0").args"; echo --- >> "$RECORD_DIR/$(basename "$0").args"'

const STUBS: Readonly<Record<Stub, string>> = {
  node: [
    '#!/bin/sh',
    'case "$1" in',
    '  -p) echo "${STUB_NODE_VERSION:-22.18.0}" ;;',
    '  --version) echo "v${STUB_NODE_VERSION:-22.18.0}" ;;',
    `  *) ${RECORD}; echo "$PATH" > "$RECORD_DIR/node.path"; /usr/bin/mkdir -p apps/loopclaw/dist; echo '#!/usr/bin/env node' > apps/loopclaw/dist/cli.js; exit "\${STUB_NODE_BUILD_EXIT:-0}" ;;`,
    'esac',
  ].join('\n'),
  git: ['#!/bin/sh', RECORD, 'case "$*" in *"rev-parse HEAD"*) echo "${STUB_GIT_SHA:-0000000000000000000000000000000000000000}" ;; esac'].join('\n'),
  pnpm: ['#!/bin/sh', RECORD, 'exit "${STUB_PNPM_EXIT:-0}"'].join('\n'),
  // `enable --install-directory <dir> pnpm` writes a recording pnpm into <dir>, as corepack does.
  corepack: [
    '#!/bin/sh',
    RECORD,
    'if [ "$1" = enable ] && [ "$2" = --install-directory ]; then',
    `  printf '%s\\n' '#!/bin/sh' '${RECORD}' > "$3/pnpm"`,
    '  /usr/bin/chmod +x "$3/pnpm"',
    'fi',
  ].join('\n'),
  // `uname -s` answers Linux and `uname -m` the machine the test names.
  uname: ['#!/bin/sh', 'case "$1" in -s) echo "${STUB_UNAME_S:-Linux}" ;; -m) echo "${STUB_UNAME_M:-aarch64}" ;; esac'].join('\n'),
  // `curl ... -o <file> <url>` copies the fixture tarball the test prepared to <file>.
  curl: [
    '#!/bin/sh',
    RECORD,
    'out=""; while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; *) shift ;; esac; done',
    '/usr/bin/cp "$STUB_CURL_FILE" "$out"',
  ].join('\n'),
}

function machine(stubs: readonly Stub[]): Machine {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-install-'))
  scratch.push(root)
  const checkout = join(root, 'loopzero')
  mkdirSync(join(checkout, 'apps', 'loopclaw'), { recursive: true })
  copyFileSync(INSTALL, join(checkout, 'apps', 'loopclaw', 'install.sh'))
  const bin = join(root, 'stubs')
  mkdirSync(bin)
  for (const tool of SYSTEM_TOOLS) symlinkSync(`/usr/bin/${tool}`, join(bin, tool))
  symlinkSync('/usr/bin/basename', join(bin, 'basename'))
  for (const stub of stubs) writeFileSync(join(bin, stub), `${STUBS[stub]}\n`, { mode: 0o755 })
  const home = join(root, 'home')
  const records = join(root, 'records')
  mkdirSync(home)
  mkdirSync(records)
  return {
    root,
    checkout,
    home,
    binDir: join(home, '.local', 'bin'),
    shimDir: join(root, 'data', 'loopclaw', 'bin'),
    records,
    path: bin,
  }
}

function install(m: Machine, env: Record<string, string> = {}): { status: number | null; stderr: string; stdout: string } {
  const result = spawnSync('/usr/bin/bash', [join(m.checkout, 'apps', 'loopclaw', 'install.sh')], {
    cwd: m.root,
    env: { PATH: m.path, HOME: m.home, XDG_DATA_HOME: join(m.root, 'data'), RECORD_DIR: m.records, ...env },
    encoding: 'utf8',
  })
  return { status: result.status, stderr: result.stderr, stdout: result.stdout }
}

/** Each call's argv, in order, for one stub. */
function calls(m: Machine, stub: Stub): string[][] {
  const file = join(m.records, `${stub}.args`)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('---\n')
    .filter((block) => block !== '')
    .map((block) => block.split('\n').filter((line) => line !== ''))
}

function launcher(m: Machine): string {
  return join(m.binDir, 'loopclaw')
}

describe('install.sh', () => {
  it('install refuses without git, and refuses an old node when told not to install one', () => {
    const noGit = machine(['node', 'pnpm'])
    const refusedGit = install(noGit)
    expect(refusedGit.status).toBe(1)
    expect(refusedGit.stderr).toMatch(/^loopclaw install: git .*required/m)
    expect(existsSync(launcher(noGit))).toBe(false)

    const oldNode = machine(['node', 'git', 'pnpm'])
    const refusedNode = install(oldNode, { STUB_NODE_VERSION: '20.0.0', LOOPCLAW_INSTALL_NODE: 'no' })
    expect(refusedNode.status).toBe(1)
    expect(refusedNode.stderr).toMatch(/^loopclaw install: node 22\.18\.0 .*required/m)
    expect(existsSync(launcher(oldNode))).toBe(false)
    expect(calls(oldNode, 'pnpm')).toEqual([])
  })

  it.each(['22.12.0', '22.17.9', '23.8.0', '24.10.9'])('with LOOPCLAW_INSTALL_NODE=no, refuses Node %s before installing or writing a launcher', (version) => {
    const m = machine(['node', 'git', 'pnpm'])
    const result = install(m, { STUB_NODE_VERSION: version, LOOPCLAW_INSTALL_NODE: 'no' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('node 22.18.0 or 24.11.0 and later is required')
    expect(calls(m, 'pnpm')).toEqual([])
    expect(existsSync(launcher(m))).toBe(false)
  })

  it('install runs the filtered install and build, then writes one launcher, twice', () => {
    const m = machine(['node', 'git', 'pnpm'])
    for (let run = 0; run < 2; run += 1) {
      const result = install(m)
      expect(result.status, result.stderr).toBe(0)
    }
    expect(calls(m, 'pnpm')).toEqual([
      ['install', '--frozen-lockfile', '--filter', 'loopclaw...'],
      ['install', '--frozen-lockfile', '--filter', 'loopclaw...'],
    ])
    expect(calls(m, 'node').filter((argv) => argv[0] === 'scripts/live-model-build.mjs')).toEqual([
      ['scripts/live-model-build.mjs', 'loopclaw'],
      ['scripts/live-model-build.mjs', 'loopclaw'],
    ])
    expect(readFileSync(launcher(m), 'utf8')).toBe(
      `#!/bin/sh\nexec node "${join(m.checkout, 'apps', 'loopclaw', 'dist', 'cli.js')}" "$@"\n`,
    )
    expect(statSync(launcher(m)).mode & 0o777).toBe(0o755)
    expect(readdirSync(m.binDir)).toEqual(['loopclaw'])
  })

  it('install stops when the package install fails and writes no launcher', () => {
    const m = machine(['node', 'git', 'pnpm'])
    const result = install(m, { STUB_PNPM_EXIT: '1' })
    expect(result.status).not.toBe(0)
    expect(existsSync(launcher(m))).toBe(false)
  })

  it('the Install section documents the npm registry install first and the checkout install second', () => {
    const readme = readFileSync(README, 'utf8')
    const section = readme.split(/^## /m).find((part) => part.startsWith('Install\n'))
    expect(section, 'README.md has a "## Install" section').toBeDefined()
    const blocks = [...section!.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1]!.trim())
    expect(blocks.slice(0, 2)).toEqual([
      'npm i -g loopclaw',
      'git clone https://github.com/getloopscale/loopzero.git loopzero && loopzero/apps/loopclaw/install.sh',
    ])
  })

  it('install puts a user-owned package-manager shim on PATH when none is installed', () => {
    const m = machine(['node', 'git', 'corepack'])
    const result = install(m)
    expect(result.status, result.stderr).toBe(0)
    expect(calls(m, 'corepack')).toEqual([['enable', '--install-directory', m.shimDir, 'pnpm']])
    expect(m.shimDir.startsWith(join(m.root, 'data'))).toBe(true)
    expect(calls(m, 'pnpm')[0]?.[0]).toBe('install')
    expect(readFileSync(join(m.records, 'node.path'), 'utf8').startsWith(`${m.shimDir}:`)).toBe(true)
  })

  it('install leaves an installed package manager untouched', () => {
    const m = machine(['node', 'git', 'corepack', 'pnpm'])
    expect(install(m).status).toBe(0)
    expect(calls(m, 'corepack')).toEqual([])
  })

  it('install creates a missing bin directory', () => {
    const m = machine(['node', 'git', 'pnpm'])
    const binDir = join(m.root, 'nested', 'missing', 'bin')
    const result = install(m, { LOOPCLAW_BIN_DIR: binDir })
    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(binDir, 'loopclaw'))).toBe(true)
    expect(result.stdout).toContain(`${binDir} is not on PATH`)
  })

  it('install writes the installed commit only after the build and the launcher succeed', () => {
    const sha = 'abcdef0123456789abcdef0123456789abcdef01'
    const m = machine(['node', 'git', 'pnpm'])
    const marker = join(m.checkout, 'apps', 'loopclaw', 'dist', '.installed-commit')
    expect(install(m, { STUB_GIT_SHA: sha }).status).toBe(0)
    expect(readFileSync(marker, 'utf8').trim()).toBe(sha)

    for (const failure of [{ STUB_PNPM_EXIT: '1' }, { STUB_NODE_BUILD_EXIT: '1' }] as Array<Record<string, string>>) {
      const failing = machine(['node', 'git', 'pnpm'])
      expect(install(failing, { STUB_GIT_SHA: sha, ...failure }).status).toBe(1)
      expect(existsSync(join(failing.checkout, 'apps', 'loopclaw', 'dist', '.installed-commit'))).toBe(false)
    }
  })
})

/**
 * OC-133: on a machine with no supported Node (a fresh NVIDIA Jetson or Boat VM), install.sh
 * downloads the official release pinned in `node-release.sha256`, checks its SHA-256 against the
 * pin before extracting it, and builds and launches LoopClaw with it. The download is a stub that
 * serves a fixture tarball; the pins file in the scratch checkout carries the fixture's own digest.
 */
describe('install.sh installs Node when none is supported', () => {
  const FIXTURE_VERSION = '22.99.0'

  /** A `node-v<version>-linux-<arch>.tar.gz` whose `bin/node` is the recording node stub. */
  function nodeTarball(m: Machine, arch: string, binary = STUBS.node.replaceAll('${STUB_NODE_VERSION:-22.18.0}', FIXTURE_VERSION)): { file: string; sha256: string; name: string } {
    const name = `node-v${FIXTURE_VERSION}-linux-${arch}`
    const tree = join(m.root, 'fixture')
    mkdirSync(join(tree, name, 'bin'), { recursive: true })
    writeFileSync(join(tree, name, 'bin', 'node'), `${binary}\n`, { mode: 0o755 })
    const file = join(m.root, `${name}.tar.gz`)
    const packed = spawnSync('/usr/bin/tar', ['-czf', file, '-C', tree, name])
    expect(packed.status).toBe(0)
    return { file, name, sha256: createHash('sha256').update(readFileSync(file)).digest('hex') }
  }

  function pin(m: Machine, lines: readonly string[]): void {
    writeFileSync(join(m.checkout, 'apps', 'loopclaw', 'node-release.sha256'), `${lines.join('\n')}\n`)
  }

  const nodeHome = (m: Machine, arch: string): string => join(m.root, 'data', 'loopclaw', 'node', `node-v${FIXTURE_VERSION}-linux-${arch}`)

  it('without node, it downloads the pinned release, checks it and builds and launches with it', () => {
    const m = machine(['git', 'pnpm', 'uname', 'curl'])
    const tarball = nodeTarball(m, 'arm64')
    pin(m, [`${'0'.repeat(64)}  node-v${FIXTURE_VERSION}-linux-x64.tar.gz`, `${tarball.sha256}  ${tarball.name}.tar.gz`])

    const result = install(m, { STUB_CURL_FILE: tarball.file })

    expect(result.status, result.stderr).toBe(0)
    expect(calls(m, 'curl')[0]?.at(-1)).toBe(`https://nodejs.org/dist/v${FIXTURE_VERSION}/${tarball.name}.tar.gz`)
    const managed = join(nodeHome(m, 'arm64'), 'bin', 'node')
    expect(readFileSync(join(m.records, 'node.path'), 'utf8').startsWith(`${join(nodeHome(m, 'arm64'), 'bin')}:`)).toBe(true)
    expect(readFileSync(launcher(m), 'utf8')).toBe(`#!/bin/sh\nexec "${managed}" "${join(m.checkout, 'apps', 'loopclaw', 'dist', 'cli.js')}" "$@"\n`)
    expect(result.stdout).toContain(`installed Node ${FIXTURE_VERSION} in ${nodeHome(m, 'arm64')}`)
  })

  it('an x86_64 machine gets the x64 tarball', () => {
    const m = machine(['git', 'pnpm', 'uname', 'curl'])
    const tarball = nodeTarball(m, 'x64')
    pin(m, [`${tarball.sha256}  ${tarball.name}.tar.gz`])

    const result = install(m, { STUB_CURL_FILE: tarball.file, STUB_UNAME_M: 'x86_64' })

    expect(result.status, result.stderr).toBe(0)
    expect(existsSync(join(nodeHome(m, 'x64'), 'bin', 'node'))).toBe(true)
  })

  it('an old node on PATH is replaced by the pinned release, a second run downloads nothing', () => {
    const m = machine(['node', 'git', 'pnpm', 'uname', 'curl'])
    const tarball = nodeTarball(m, 'arm64')
    pin(m, [`${tarball.sha256}  ${tarball.name}.tar.gz`])

    expect(install(m, { STUB_CURL_FILE: tarball.file, STUB_NODE_VERSION: '20.0.0' }).status).toBe(0)
    expect(install(m, { STUB_CURL_FILE: tarball.file, STUB_NODE_VERSION: '20.0.0' }).status).toBe(0)

    expect(calls(m, 'curl')).toHaveLength(1)
    expect(readFileSync(launcher(m), 'utf8')).toContain(join(nodeHome(m, 'arm64'), 'bin', 'node'))
  })

  it('a download that does not match its pinned SHA-256 is refused and nothing is installed', () => {
    const m = machine(['git', 'pnpm', 'uname', 'curl'])
    const tarball = nodeTarball(m, 'arm64')
    const wrong = 'f'.repeat(64)
    pin(m, [`${wrong}  ${tarball.name}.tar.gz`])

    const result = install(m, { STUB_CURL_FILE: tarball.file })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`loopclaw install: ${tarball.name}.tar.gz does not match its pinned SHA-256 ${wrong}; nothing was installed`)
    expect(existsSync(nodeHome(m, 'arm64'))).toBe(false)
    expect(readdirSync(join(m.root, 'data', 'loopclaw', 'node'))).toEqual([])
    expect(calls(m, 'pnpm')).toEqual([])
    expect(existsSync(launcher(m))).toBe(false)
  })

  it('a downloaded Node that does not start (a musl system) is refused and nothing is installed', () => {
    const m = machine(['git', 'pnpm', 'uname', 'curl'])
    const tarball = nodeTarball(m, 'arm64', '#!/bin/sh\nexit 127')
    pin(m, [`${tarball.sha256}  ${tarball.name}.tar.gz`])

    const result = install(m, { STUB_CURL_FILE: tarball.file })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`loopclaw install: Node ${FIXTURE_VERSION} for linux-arm64 does not run on this system (the official builds need glibc); nothing was installed`)
    expect(readdirSync(join(m.root, 'data', 'loopclaw', 'node'))).toEqual([])
    expect(existsSync(launcher(m))).toBe(false)
  })

  it.each([
    [{ STUB_UNAME_M: 'riscv64' }, 'no official Node build is pinned for riscv64'],
    [{ STUB_UNAME_S: 'Darwin' }, 'installs Node on Linux only (this is Darwin)'],
  ])('a machine with no pinned build (%o) is refused before any download', (env, message) => {
    const m = machine(['git', 'pnpm', 'uname', 'curl'])
    pin(m, [`${'0'.repeat(64)}  node-v${FIXTURE_VERSION}-linux-arm64.tar.gz`])

    const result = install(m, env)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`loopclaw install: ${message}; install node 22.18.0 or 24.11.0 and later yourself`)
    expect(calls(m, 'curl')).toEqual([])
  })

  it('the download needs curl and says so', () => {
    const m = machine(['git', 'pnpm', 'uname'])
    pin(m, [`${'0'.repeat(64)}  node-v${FIXTURE_VERSION}-linux-arm64.tar.gz`])

    const result = install(m)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('loopclaw install: curl is required to install Node')
  })

  it('the pinned release satisfies the engines range and names one tarball per Linux architecture', () => {
    const lines = readFileSync(join(APP_DIR, 'node-release.sha256'), 'utf8').trim().split('\n')
    const parsed = lines.map((line) => /^([0-9a-f]{64}) {2}node-v(\d+)\.(\d+)\.(\d+)-linux-(x64|arm64)\.tar\.gz$/.exec(line))
    expect(parsed.every((match) => match !== null), lines.join('\n')).toBe(true)
    expect(parsed.map((match) => match![5]).sort()).toEqual(['arm64', 'x64'])
    const versions = new Set(parsed.map((match) => `${match![2]}.${match![3]}.${match![4]}`))
    expect(versions.size).toBe(1)
    const [major, minor] = [...versions][0]!.split('.').map(Number) as [number, number]
    const { engines } = JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')) as { engines: { node: string } }
    expect(engines.node).toBe('^22.18.0 || >=24.11.0')
    expect((major === 22 && minor >= 18) || (major === 24 && minor >= 11) || major >= 25).toBe(true)
  })
})
