import { defineConfig } from '../../../packages/loopzero/src/config/define-config.js'
/**
 * Fixture (T4.2) — LoopZero app using `useDatabase` with sqlite connector.
 *
 * No `storage:` block needed — `useDatabase` is call-site primitive that
 * gets its connector via the userland call (mirrors `useUnstorage` pattern).
 */

export default defineConfig({})
