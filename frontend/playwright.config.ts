import { defineConfig } from "@playwright/test";

// End-to-end journey against a running stack: backend on :8000 and frontend on :3000
// (override with E2E_BASE_URL). Uses the locally installed Chrome, so no browser download.
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  use: { baseURL: process.env.E2E_BASE_URL || "http://localhost:3000", channel: "chrome", viewport: { width: 1440, height: 900 } },
});
