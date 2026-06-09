/**
 * LoopZero configuration — loopzero.config.ts
 *
 * This is the ONLY file where you wire decorators into LoopZero.
 * One line: httpDecoratorsPlugin({ controllers, container })
 */
// import { defineConfig } from 'loopzero/server'
// import { httpDecoratorsPlugin } from '@getloopscale/loopzero-http-decorators/loopzero-plugin'
// import { Container } from '@getloopscale/loopzero-di'

import { TasksController } from './server/controllers/tasks.controller.js'
import { HealthController } from './server/controllers/health.controller.js'
import { TaskService } from './server/services/task.service.js'

/**
 * In a real LoopZero app, this would be:
 *
 * export default defineConfig({
 *   plugins: [
 *     httpDecoratorsPlugin({
 *       controllers: [TasksController, HealthController],
 *       container,  // @getloopscale/loopzero-di Container with registered services
 *     })
 *   ]
 * })
 *
 * The plugin registers an onRequest hook that intercepts HTTP requests
 * matching decorator-defined routes BEFORE LoopZero's file-based scanner.
 * Both styles (decorators + defineRoute files) coexist in the same app.
 */

// For this standalone example, we export the config for the demo runner
export const controllers = [TasksController, HealthController]
export const services = { TaskService }
