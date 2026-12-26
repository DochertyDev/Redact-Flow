import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  outputDir: './node_modules/.playwright-results',
  use: {
    baseURL: 'http://127.0.0.1:5173',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
  },
  webServer: [
    {
      command: 'python -B -m uvicorn app.main:app --host 127.0.0.1 --port 8765',
      cwd: '../backend',
      url: 'http://127.0.0.1:8765/api/health',
      timeout: 120_000,
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 5173 --strictPort',
      env: { VITE_BACKEND_URL: 'http://127.0.0.1:8765/api' },
      url: 'http://127.0.0.1:5173',
    },
  ],
});
