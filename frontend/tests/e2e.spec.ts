import { prepare, select } from './export';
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
  const payload = await prepare(page);
  const next = page.getByRole('button', { name: 'Next Step' });
  await expect(next).toBeEnabled();
  await next.click();
  await select(page);
  await expect(next).toBeDisabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'llm_output.txt', mimeType: 'text/plain', buffer: Buffer.from(payload),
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
    data: { token_map_id: removed.url().split('/').pop(), text: payload, namespace: payload.split(':')[1] },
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

test('only the selected export restores and mismatches never yield partial output', async ({ page }) => {
  const first = await prepare(page);
  const preview = page.getByLabel('Outgoing text');
  await page.evaluate(() => {
    navigator.clipboard.writeText = async text => { document.body.dataset.copied = text; };
  });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Copy Sanitized Text');
  await expect(page.locator('body')).toHaveAttribute('data-copied', first);
  const download = page.waitForEvent('download');
  await click('Download Sanitized File');
  const file = await download;
  expect(file.suggestedFilename()).toBe('sanitized.txt');
  expect(await readFile(await file.path(), 'utf8')).toBe(first);
  if (process.env.EXPORT_SCREENSHOT) await page.screenshot({ path: process.env.EXPORT_SCREENSHOT, fullPage: true });
  await click('Prepare another export');
  await expect(preview).not.toHaveText(first);
  const second = await preview.innerText();
  await click('Next Step');
  await click('Switch to Paste Text');
  const reply = page.locator('textarea');
  const restore = page.getByRole('button', { name: 'Detokenize', exact: true });
  const copy = page.getByRole('button', { name: 'Copy Detokenized Text' });
  await reply.fill(second);
  await expect(restore).toBeDisabled();
  await select(page, 2);
  await restore.click();
  await expect(copy).toBeEnabled();
  await select(page);
  await expect(copy).toBeDisabled();
  for (const input of [second, first + second, first + first.replace(':1]', ':99]'), 'plain reply']) {
    await reply.fill(input);
    await restore.click();
    await expect(page.getByRole('alert')).toContainText(input === 'plain reply' ? 'No placeholders' : 'selected export');
    await expect(copy).toBeDisabled();
    await expect(page.getByText(original, { exact: true })).toHaveCount(0);
    if (process.env.REPLY_SCREENSHOT && input === first + second) {
      await page.screenshot({ path: process.env.REPLY_SCREENSHOT, fullPage: true });
    }
  }
  await reply.fill(first);
  await restore.click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
});

test('different documents with the same review counters cannot exchange replies', async ({ page, context }) => {
  const first = await prepare(page);
  const other = await context.newPage();
  await other.goto('/');
  await other.locator('input[type=file]').setInputFiles({
    name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('Contact Jane Doe at 123-456-7890. SSN: 123-45-6789.'),
  });
  await other.getByRole('button', { name: 'Proceed to Sanitization' }).click();
  await other.getByRole('button', { name: 'Sanitize', exact: true }).click();
  await expect(sanitizedPanel(other)).toHaveText(sanitized);
  const second = await prepare(other);
  await page.getByRole('button', { name: 'Next Step' }).click();
  await select(page);
  await page.getByRole('button', { name: 'Switch to Paste Text' }).click();
  await page.locator('textarea').fill(second);
  await page.getByRole('button', { name: 'Detokenize', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('selected export');
  await expect(page.getByRole('button', { name: 'Copy Detokenized Text' })).toBeDisabled();
  const [one, two] = first.match(/\[RF:[^\]]+\]/g)!;
  await page.locator('textarea').fill(two + one + two);
  await page.getByRole('button', { name: 'Detokenize', exact: true }).click();
  await expect(page.getByText('123-456-7890John Doe123-456-7890', { exact: true })).toBeVisible();
});
