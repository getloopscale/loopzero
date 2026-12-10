import './runtime.js'
import 'reflect-metadata'

import { homedir } from 'node:os'

import { resolveSecretRefs } from 'loopzero-agents/auth'
import { serveAcp } from 'loopzero-acp'
import { InstanceConfigError } from 'loopzero-host/instance-config'
import { Agent } from 'loopzero-sdk'
import type { SDKAgent } from 'loopzero-sdk'

import { toSdkAgentOptions, type LoopClawAgentOptions } from './agent/create-agent.js'
import { loadConfiguration, loopclawConfig } from './config-file.js'
import { createAgentFactory } from './control-plane/agent-factory.js'
import type { CreateAgent } from './control-plane/agent-factory.js'
import { describeError } from './control-plane/errors.js'
import { applyInstance, resolveInstance } from './instance.js'
import { loopclawVersion } from './version.js'

/**
 * `loopclaw acp` (OC-68): the `/control` agent served over the Agent Client Protocol on stdin/stdout, so an ACP
 * host such as Zed drives it. Stdout carries the protocol, so every diagnostic goes to stderr. Each ACP session
 * gets its own agent from the same factory as a `/control` turn, with the model key passed explicitly; tool calls
 * round-trip through the host's permission prompt (`ask`).
 */
function fail(error: unknown): never {
  process.stderr.write(`loopclaw: ${describeError(error)}\n`)
  process.exit(1)
}

try {
  try {
    loopclawConfig.applyEntryArgs(process.argv.slice(2), process.env)
  } catch (error) {
    if (!(error instanceof InstanceConfigError)) throw error
    process.stderr.write(`loopclaw: ${error.message}\n`)
    process.exit(2)
  }
  loadConfiguration(process.env, homedir())
  const instance = resolveInstance(process.env, { homeDir: homedir() })
  await applyInstance(instance, process.env)
  const secretRefs = await resolveSecretRefs(process.env)
  Object.assign(process.env, secretRefs.env)
  const workspace = instance.workspace
  const createSdkAgent = (options: LoopClawAgentOptions): Promise<SDKAgent> => Agent.create(toSdkAgentOptions({ ...options, local: { ...options.local, ...(workspace === undefined ? {} : { cwd: workspace }) } }))
  const create: CreateAgent = createSdkAgent
  const factory = createAgentFactory(process.env, create)
  await serveAcp({
    agent: async () => (await factory()) as unknown as SDKAgent,
    info: { name: 'loopclaw', title: 'LoopClaw', version: loopclawVersion() },
    permissionDefault: 'ask',
    log: (line) => process.stderr.write(`${line}\n`),
  })
} catch (error) {
  fail(error)
}
