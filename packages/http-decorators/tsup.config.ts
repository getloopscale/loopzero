import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts', 'src/loopzero-plugin.ts'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ['loopzero', 'reflect-metadata', 'zod'],
})
