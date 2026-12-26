import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';

const original = 'Contact John Doe at 123-456-7890. SSN: 123-45-6789.';
const sanitized = 'Contact [PERSON_1] at [PHONE_NUMBER_1]. SSN: [US_SSN_1].';

function sanitizedPanel(page: Page) {
  const heading = page.getByRole('heading', { name: 'Sanitized Document' });
  return page.locator('.glass-card').filter({ has: heading }).locator('.glass-panel');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from(original),
  });
  await expect(page.getByText('test.txt', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Proceed to Sanitization' }).click();
  const sanitize = page.getByRole('button', { name: 'Sanitize', exact: true });
  await expect(sanitize).toBeEnabled();
  await sanitize.click();
  const heading = page.getByRole('heading', { name: 'Sanitized Document' });
  await expect(heading).toBeVisible();
  await expect(sanitizedPanel(page)).toHaveText(sanitized);
});

test('sanitized output contains no original identifiers', async ({ page }) => {
  const output = sanitizedPanel(page);
  for (const value of ['John Doe', '123-456-7890', '123-45-6789']) {
    await expect(output).not.toContainText(value);
  }
});

test('detokenize, download the restored document and start over', async ({ page }) => {
  const next = page.getByRole('button', { name: 'Next Step' });
  await expect(next).toBeEnabled();
  await next.click();
  await expect(next).toBeDisabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'llm_output.txt', mimeType: 'text/plain', buffer: Buffer.from(sanitized),
  });
  await page.getByRole('button', { name: 'Detokenize', exact: true }).click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Detokenized File' }).click();
  const file = await download;
  expect(await readFile(await file.path(), 'utf8')).toBe(original);

  await expect(page.getByText('Process Complete!')).toBeVisible();
  await expect(page.getByText(original, { exact: true })).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Download Final File' })).not.toBeVisible();
  const startOver = page.getByRole('button', { name: 'Start Over' });
  await expect(startOver).toBeVisible();
  const button = await startOver.boundingBox();
  const card = await page.locator('.glass-card').filter({ has: startOver }).boundingBox();
  expect(Math.abs(button!.x + button!.width / 2 - card!.x - card!.width / 2)).toBeLessThan(10);
  const deletion = page.waitForResponse(r => r.request().method() === 'DELETE');
  await startOver.click();
  const removed = await deletion;
  expect(removed.status()).toBe(200);
  const restore = await page.request.post(new URL('../detokenize', removed.url()).href, {
    data: { token_map_id: removed.url().split('/').pop(), text: sanitized },
  });
  expect(restore.status()).toBe(404);
  expect((await restore.json()).code).toBe('TOKEN_MAP_NOT_FOUND');
  await expect(page.getByRole('heading', { name: 'Upload or Paste Document' })).toBeVisible();
  const proceed = page.getByRole('button', { name: 'Proceed to Sanitization' });
  await expect(proceed).toBeDisabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'next.txt', mimeType: 'text/plain', buffer: Buffer.from('New text'),
  });
  await expect(proceed).toBeEnabled();
});
