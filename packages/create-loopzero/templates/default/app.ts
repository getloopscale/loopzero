/**
 * LoopZero App — convention over configuration.
 *
 * LoopZeroApp.create() auto-wires everything:
 *   Controllers → routes inferred from class name
 *   Agents → endpoints inferred from class name
 *   Providers → injected via DI
 *
 * Zero manual route mapping. Zero plumbing.
 */
import 'reflect-metadata'
import { readFileSync } from 'node:fs'
import { LoopZeroApp } from '@getloopscale/loopzero-http/app'
import { TasksController } from './server/controllers/tasks.controller.js'
import { AssistantAgent } from './server/agents/assistant.agent.js'
import { TaskTools } from './server/toolboxes/task.tools.js'

let html: string | undefined
try { html = readFileSync(new URL('./public/index.html', import.meta.url), 'utf-8') } catch { /* no frontend */ }

const app = await LoopZeroApp.create({
  controllers: [TasksController],
  agents: [AssistantAgent],
  providers: [TaskTools],
  html,
  readinessChecks: [
    async () => ({ name: 'store', healthy: true }),
  ],
})

await app.listen(3000)
