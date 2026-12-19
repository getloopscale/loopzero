import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { containerTarget } from './support/container-target.js'
import { Docker, type DockerResult, parseTurn, TURN_CLIENT } from './support/docker.js'
import { type ContainerModel, containerModel } from './support/model-credential.js'

/**
 * OC-133, the install the Jetson and Boat guides document: on a clean `ubuntu:22.04` (the JetPack 6
 * base) for linux/arm64, a non-root user installs the published `loopclaw` from the npm registry,
 * onboards, starts, and gets a real-model reply within 60 s. Nothing is compiled on the machine, so
 * it fits a small board; building from a checkout needs far more memory (getloopscale/loopzero#35).
 *
 * Node comes from the release pinned in `node-release.sha256`, checked against its SHA-256, as a
 * person following the guide installs it from nodejs.org. `LOOPCLAW_REGISTRY_VERSION` picks the
 * published version, by default this checkout's. Runs only with LOOPCLAW_CONTAINER=1 and
 * LOOPCLAW_CONTAINER_PLATFORM=linux/arm64, where Docker and the model's credential are required: a
 * key, or a ChatGPT login mounted read-only (`support/model-credential.ts`).
 */
const CONTAINER = process.env.LOOPCLAW_CONTAINER === '1'
const TARGET = containerTarget(process.env.LOOPCLAW_CONTAINER_PLATFORM)
const APP_DIR = fileURLToPath(new URL('../..', import.meta.url))
const VERSION = (process.env.LOOPCLAW_REGISTRY_VERSION ?? JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')).version).trim()
const USER = 'claw'
const CONFIG = `/home/${USER}/.config/loopclaw/loopclaw.env`
const PREFIX = `/home/${USER}/.npm-global`

let docker: Docker | undefined
let name: string | undefined
let credential: ContainerModel | undefined

function report(step: string, result: DockerResult): void {
  process.stdout.write(`[${step}] exit ${result.code} in ${result.elapsedMs} ms\n`)
}

function asUser(script: string, deadlineMs: number, options: { detach?: boolean } = {}): Promise<DockerResult> {
  const detach = options.detach === true ? ['-d'] : []
  return docker!.run(['exec', ...detach, '-u', USER, '-w', `/home/${USER}`, name!, 'bash', '-c', `export NPM_CONFIG_PREFIX=${PREFIX} PATH="${PREFIX}/bin:$PATH"; ${script}`], deadlineMs)
}

/** Root commands that install the pinned arm64 Node release, refusing it unless its digest matches. */
function pinnedNodeAsRoot(): string {
  const pin = readFileSync(join(APP_DIR, 'node-release.sha256'), 'utf8')
    .split('\n')
    .find((line) => line.endsWith('-linux-arm64.tar.gz'))
  if (pin === undefined) throw new Error('node-release.sha256 has no linux-arm64 release')
  const [sum, file] = pin.split(/\s+/) as [string, string]
  const version = /^node-(v[\d.]+)-/.exec(file)![1]
  return [
    'cd /tmp',
    `curl -fsSLO https://nodejs.org/dist/${version}/${file}`,
    `printf '%s  %s\\n' ${sum} ${file} | sha256sum -c --status -`,
    `tar -xzf ${file} -C /usr/local --strip-components=1`,
    `rm ${file}`,
  ].join(' && ')
}

afterEach(async () => {
  const current = docker
  const container = name
  docker = undefined
  name = undefined
  if (current === undefined || container === undefined) return
  try {
    const log = await current.run(['exec', container, 'cat', `/home/${USER}/loopclaw.log`], 30_000)
    process.stdout.write(`[instance log]\n${log.stdout.slice(-4000)}\n`)
    const config = await current.run(['exec', container, 'cat', CONFIG], 30_000, { capture: false })
    const token = parseEnv(config.stdout).LOOPCLAW_CONTROL_TOKEN ?? ''
    expect(credential?.leaks(current) ?? [], 'commands that printed the model credential').toEqual([])
    expect(current.leaks(token), 'commands that printed the control token').toEqual([])
  } finally {
    credential = undefined
    await current.run(['rm', '-f', container], 60_000)
  }
}, 120_000)

describe.skipIf(!CONTAINER || TARGET.platform !== 'linux/arm64' || TARGET.skipReason !== undefined)('a clean linux/arm64 container installs LoopClaw from the npm registry', () => {
  it('a clean arm64 container installs the published loopclaw, onboards and replies within 60 s', { timeout: 900_000 }, async () => {
    credential = containerModel()
    docker = Docker.require()
    name = `loopclaw-registry-${randomBytes(4).toString('hex')}`
    const run = await docker.run(['run', '-d', '--platform', TARGET.platform!, '--name', name, ...credential.runArgs, TARGET.image, 'sleep', 'infinity'], 300_000)
    expect(run.code, run.stderr).toBe(0)
    expect((await docker.run(['exec', name, 'uname', '-m'], 30_000)).stdout.trim()).toBe(TARGET.machine)

    const prepared = await docker.run(['exec', name, 'bash', '-c', `${TARGET.prepareAsRoot} && ${pinnedNodeAsRoot()}`], 900_000)
    report('prerequisites and node', prepared)
    expect(prepared.code, prepared.stderr.slice(-2000)).toBe(0)
    // The user takes the runner's uid, so the login mounted read-only (mode 600, the runner's) is its own.
    expect((await docker.run(['exec', name, 'useradd', '-m', '-s', '/bin/bash', '-o', '-u', String(process.getuid!()), USER], 30_000)).code).toBe(0)

    const install = await asUser(`npm install -g loopclaw@${VERSION}`, 600_000)
    report('npm install', install)
    expect(install.code, install.stderr.slice(-2000)).toBe(0)
    const version = await asUser('loopclaw --version', 30_000)
    expect(version.stdout.trim()).toBe(VERSION)

    const onboard = await asUser(`loopclaw onboard --yes --model "$LOOPCLAW_MODEL" --api-key-env ${credential.keyVariable} --port 8787 --owners telegram:owner`, 60_000)
    report('onboard', onboard)
    expect(onboard.code, onboard.stderr).toBe(0)

    const started = await asUser('exec loopclaw start > ~/loopclaw.log 2>&1', 30_000, { detach: true })
    expect(started.code).toBe(0)
    const startedAt = Date.now()
    // `ws` resolves from the installed package's own directory.
    const turnResult = await docker.run(
      ['exec', '-u', USER, '-w', `${PREFIX}/lib/node_modules/loopclaw`, name, 'bash', '-c', 'exec node --input-type=module -e "$0" "$@"', TURN_CLIENT, '8787', CONFIG, String(startedAt + 60_000)],
      90_000,
    )
    const turn = parseTurn(turnResult)
    process.stdout.write(`[turn] ${turn.status} after ${turn.finishedAt - startedAt} ms: ${turn.text.slice(0, 200)}\n`)
    expect(turn.status, turn.error).toBe('finished')
    expect(turn.finishedAt - startedAt).toBeLessThan(60_000)
  })
})
