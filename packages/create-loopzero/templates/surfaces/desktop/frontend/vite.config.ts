import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/**
 * M47 — the desktop webview bundle. A React app (`@getloopscale/loopzero-ui` + `useAgent`) that imports bare specifiers
 * (`loopzero/client`, `@getloopscale/loopzero-ui`, `@getloopscale/loopzero-tauri`), so it must be bundled; Vite emits `frontend/dist`,
 * which `src-tauri/tauri.conf.json` serves as `frontendDist`. `@vitejs/plugin-react` compiles the JSX.
 */
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5173, strictPort: true },
  clearScreen: false,
})
