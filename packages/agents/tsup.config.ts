import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    decorators: 'src/decorators-entry.ts',
    bridge: 'src/bridge-entry.ts',
    testing: 'src/testing/index.ts',
  },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ['@getloopscale/loopzero-http', '@getloopscale/loopzero-sdk', 'reflect-metadata', 'zod'],
})
