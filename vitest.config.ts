import { defineConfig } from 'vitest/config'

const ci = process.env.CI === 'true' || process.env.CI === '1'

/**
 * CI runs 53 test files on a 2–4 core runner. One worker per file starves the
 * main thread, and a fast test can measure past its timeout while it waits for
 * a slot. Capping the pool fixes that at the cause; a wider per-test timeout
 * keeps a loaded runner from being reported as a hang. Locally both keep the
 * vitest defaults.
 */
const ciLimits = ci ? { maxWorkers: 2, testTimeout: 15_000 } : {}

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    passWithNoTests: true,
    ...ciLimits,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'lcov'],
    },
  },
})
