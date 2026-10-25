import { defineConfig, devices } from "@playwright/test";

/**
 * Website E2E against the production build (`npm run build` first): `next start` on port 3200.
 * RESTORA_DOWNLOAD_BASE_URL is cleared so the download checks see the real "not published" state.
 */
const PORT = 3200;

export default defineConfig({
  testDir: "e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { RESTORA_DOWNLOAD_BASE_URL: "", NODE_ENV: "production" },
  },
});
