import react from '@vitejs/plugin-react'
import { build as viteBuild } from 'vite'

import type { LoopZeroConfig } from '../config/schema.js'
import { loopZeroPlugin } from '../vite-plugin/index.js'

import type { DeployAdapter } from './types.js'

export const nodeAdapter: DeployAdapter = {
  name: 'node',

  async build(config: LoopZeroConfig, cwd: string): Promise<void> {
    // Client build
    await viteBuild({
      root: cwd,
      plugins: [react(), loopZeroPlugin({ root: cwd, ssr: config.ssr })],
      build: {
        outDir: '.loopscale/client',
        emptyOutDir: true,
      },
      logLevel: 'info',
    })

    // SSR build (only when ssr: true)
    if (config.ssr) {
      // eslint-disable-next-line no-console -- CLI build progress
      console.log('\n  Building SSR...\n')
      await viteBuild({
        root: cwd,
        plugins: [react(), loopZeroPlugin({ root: cwd, ssr: true })],
        build: {
          ssr: true,
          outDir: '.loopscale/server',
          emptyOutDir: true,
          rollupOptions: {
            input: '/@loopzero/entry-server',
          },
        },
        logLevel: 'info',
      })
    }
  },
}
