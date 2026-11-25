import './runtime.js'
import 'reflect-metadata'

import { homedir } from 'node:os'

import { resolveSecretRefs } from '@getloopscale/loopzero-agents/auth'
import { serveAcp } from '@getloopscale/loopzero-acp'
import { InstanceConfigError } from '@getloopscale/loopzero-host/instance-config'
import { Agent } from '@getloopscale/loopzero-sdk'
import type { SDKAgent } from '@getloopscale/loopzero-sdk'

import type { LoopBotAgentOptions } from './agent/create-agent.js'
import { loadConfiguration, loopbotConfig } from './config-file.js'
import { createAgentFactory } from './control-plane/agent-factory.js'
import type { CreateAgent } from './control-plane/agent-factory.js'
import { describeError } from './control-plane/errors.js'
import { applyInstance, resolveInstance } from './instance.js'

/**
 * `loopbot acp` (OC-68): the `/control` agent served over the Agent Client Protocol on stdin/stdout, so an ACP
 * host such as Zed drives it. Stdout carries the protocol, so every diagnostic goes to stderr. Each ACP session
 * gets its own agent from the same factory as a `/control` turn, with the model key passed explicitly; tool calls
 * round-trip through the host's permission prompt (`ask`).
 */
function fail(error: unknown): never {
  process.stderr.write(`loopbot: ${describeError(error)}\n`)
  process.exit(1)
}

try {
  try {
    loopbotConfig.applyEntryArgs(process.argv.slice(2), process.env)
  } catch (error) {
    if (!(error instanceof InstanceConfigError)) throw error
    process.stderr.write(`loopbot: ${error.message}\n`)
    process.exit(2)
  }
  loadConfiguration(process.env, homedir())
  const instance = resolveInstance(process.env, { homeDir: homedir() })
  await applyInstance(instance, process.env)
  const secretRefs = await resolveSecretRefs(process.env)
  Object.assign(process.env, secretRefs.env)
  const workspace = instance.workspace
  const createSdkAgent = (options: LoopBotAgentOptions): Promise<SDKAgent> => Agent.create({ ...options, local: { ...options.local, ...(workspace === undefined ? {} : { cwd: workspace }) } })
  const create: CreateAgent = createSdkAgent
  const factory = createAgentFactory(process.env, create)
  await serveAcp({
    agent: async () => (await factory()) as unknown as SDKAgent,
    info: { name: 'loopbot', title: 'LoopBot', version: '0.1.0' },
    permissionDefault: 'ask',
    log: (line) => process.stderr.write(`${line}\n`),
  })
} catch (error) {
  fail(error)
}
