import { test, expect } from '@playwright/test';

test('document and API responses stay out of the console', async ({ page }) => {
  const marker = 'syntheticcanary@example.com';
  const messages: Promise<string>[] = [];
  page.on('console', message => {
    messages.push(Promise.resolve(message.text()));
    for (const arg of message.args()) {
      messages.push(arg.jsonValue().then(value => JSON.stringify(value)));
    }
  });
  await page.goto(process.env.REDACTFLOW_TEST_URL || 'http://127.0.0.1:5173/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from(marker),
  });
  await page.getByRole('button', { name: 'Proceed to Sanitization' }).click();
  const sanitize = page.getByRole('button', { name: 'Sanitize', exact: true });
  await page.route('**/api/sanitize', route => route.fulfill({
    status: 500, json: { code: 'SANITIZATION_ERROR', message: 'Failed to sanitize text.', details: { marker: 'synthetic-error-detail' } },
  }), { times: 1 });
  const failed = page.waitForResponse(response => response.status() === 500);
  await sanitize.click();
  await failed;
  await expect(sanitize).toBeEnabled();
  await expect(page.getByRole('alert')).toContainText('Analysis failed');
  if (process.env.RECOVERY_SCREENSHOT) {
    await page.screenshot({ path: process.env.RECOVERY_SCREENSHOT });
  }
  await expect(page.getByText('synthetic-error-detail')).toHaveCount(0);
  await sanitize.click();
  await expect(page.getByText('[EMAIL_ADDRESS_1]', { exact: true }).first()).toBeVisible();
  const output = (await Promise.all(messages)).join('\n');
  expect(output).not.toContain(marker);
  expect(output).not.toContain('synthetic-error-detail');
});
