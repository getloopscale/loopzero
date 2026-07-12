import { defineConfig } from 'tsup'

export default defineConfig({
  entry: {
    // Webview glue (browser) — imports loopzero/client/core (React-free).
    index: 'src/index.ts',
    // Node sidecar helper — imports loopzero/server (streamAgentTurnInProcess).
    sidecar: 'src/sidecar.ts',
  },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  target: 'node22',
  external: ['loopzero', '@getloopscale/loopzero-sdk', '@getloopscale/loopzero-agents', '@tauri-apps/api', 'ai', 'react'],
})
