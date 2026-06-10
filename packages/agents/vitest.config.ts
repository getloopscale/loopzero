import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      '@getloopscale/loopzero-http-decorators/runtime/node': resolve(__dirname, '../http-decorators/src/runtime-node.ts'),
      '@getloopscale/loopzero-http-decorators': resolve(__dirname, '../http-decorators/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
  },
})
