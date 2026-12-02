import { defineConfig } from 'tsup'

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/iroh/index.ts',
    'src/join/index.ts',
    'src/relay/index.ts',
    'src/cli.ts',
  ],
  // `@number0/iroh` is an optional peer loaded at run time by `loopzero-remote/iroh`: bundling its
  // native addon is impossible, and an app that never dials the tunnel never installs it.
  external: ['@number0/iroh'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  // Keep the mapping, drop the embedded sources (loopzero#154).
  esbuildOptions(options) {
    options.sourcesContent = false
  },
  clean: true,
})
