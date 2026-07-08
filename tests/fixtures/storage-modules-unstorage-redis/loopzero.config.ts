import { defineConfig } from '../../../packages/loopzero/src/config/define-config.js'
/**
 * Fixture (T3.2) — LoopZero app demonstrating `useUnstorage` with a mock Redis driver.
 *
 * Note: there is no `storage:` block in this config — `useUnstorage` is a
 * call-site primitive that gets its driver via the userland call. The fixture
 * demonstrates that pattern (vs. T2.2 which uses `loopzero.config.ts > storage`
 * for PG/Redis with `usePostgres`/`useRedis`).
 */

export default defineConfig({})
