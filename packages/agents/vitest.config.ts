import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@getloopscale/loopzero-http/runtime/node': resolve(__dirname, '../http/src/runtime-node.ts'),
      '@getloopscale/loopzero-http': resolve(__dirname, '../http/src/index.ts'),
      '@getloopscale/loopzero-presenter': resolve(__dirname, '../presenter/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
})
