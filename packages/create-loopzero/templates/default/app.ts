/**
 * LoopZero App — opinionated, React-first.
 *
 * React SSR renders app/page.tsx inside app/layout.tsx.
 * Backend classes registered in server/index.ts.
 * Routes inferred from class names. Zero manual wiring.
 */
import 'reflect-metadata'
import React from 'react'
import { renderToString } from 'react-dom/server'
import { LoopZeroApp } from '@getloopscale/loopzero-http/app'
import { TasksController, AssistantAgent, TaskTools } from './server/index.js'
import Layout from './app/layout.js'
import Page from './app/page.js'

// React SSR — render the full app to HTML
const html =
  '<!DOCTYPE html>' + renderToString(React.createElement(Layout, null, React.createElement(Page)))

const app = await LoopZeroApp.create({
  controllers: [TasksController],
  agents: [AssistantAgent],
  providers: [TaskTools],
  html,
})

await app.listen(3000)
