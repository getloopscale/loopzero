import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts', 'src/postgres.ts', 'src/sqlite.ts'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  // Keep the mapping, drop the embedded sources (loopzero#154).
  esbuildOptions(options) {
    options.sourcesContent = false
  },
  clean: true,
  // `node:sqlite` has no name without the prefix.
  removeNodeProtocol: false,
})
