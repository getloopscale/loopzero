import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    globals: true,
    include: ['tests/**/*.test.ts', 'tests/**/*.test-d.ts'],
    typecheck: {
      enabled: true,
      include: ['tests/**/*.test-d.ts'],
      tsconfig: './tsconfig.json',
    },
  },
  resolve: {
    alias: {
      'loopzero/server': path.resolve(__dirname, 'packages/loopzero/src/server/index.ts'),
      'loopzero': path.resolve(__dirname, 'packages/loopzero/src/index.ts'),
    },
  },
})
