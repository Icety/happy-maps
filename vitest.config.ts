import { defineConfig } from 'vitest/config'

// Viewer tests opt into the DOM with a `// @vitest-environment happy-dom` first line.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000
  }
})
