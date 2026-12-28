import { prepare, select } from './export';
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';

const original = 'Contact John Doe at 123-456-7890. SSN: 123-45-6789.';
const sanitized = 'Contact [PERSON_1] at [PHONE_NUMBER_1]. SSN: [US_SSN_1].';

function sanitizedPanel(page: Page) {
  return page.getByRole('region', { name: 'Masked draft' });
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
  const heading = page.getByRole('heading', { name: 'Masked draft' });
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
  const next = page.getByRole('button', { name: 'Restore reply' });
  await expect(next).toBeEnabled();
  await next.click();
  await select(page);
  await expect(page.getByRole('button', { name: 'Next Step' })).toBeDisabled();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'llm_output.txt', mimeType: 'text/plain', buffer: Buffer.from(payload),
  });
  await page.getByRole('button', { name: 'Detokenize', exact: true }).click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download sensitive file' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('restored.txt');
  expect(await readFile(await file.path(), 'utf8')).toBe(original);

  await expect(page.getByRole('status')).toContainText('Sensitive download requested');
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Finish' }).click();
  await expect(page.getByRole('heading', { name: 'Preview hidden' })).toBeFocused();
  await expect(page.getByText(original, { exact: true })).toHaveCount(0);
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
  const preview = page.getByLabel('Outgoing text', { exact: true });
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
  if (process.env.EXPORT_SCREENSHOT) {
    await page.getByRole('region', { name: 'Export review' }).screenshot({ path: process.env.EXPORT_SCREENSHOT });
  }
  await click('Prepare another export');
  await expect(preview).not.toHaveText(first);
  const second = await preview.innerText();
  await click('Restore reply');
  await click('Switch to Paste Text');
  const reply = page.locator('textarea');
  const restore = page.getByRole('button', { name: 'Detokenize', exact: true });
  const copy = page.getByRole('button', { name: 'Copy sensitive text' });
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
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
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
  await page.getByRole('button', { name: 'Restore reply' }).click();
  await select(page);
  await page.getByRole('button', { name: 'Switch to Paste Text' }).click();
  await page.locator('textarea').fill(second);
  await page.getByRole('button', { name: 'Detokenize', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('selected export');
  await expect(page.getByRole('button', { name: 'Copy sensitive text' })).toBeDisabled();
  const [one, two] = first.match(/\[RF:[^\]]+\]/g)!;
  await page.locator('textarea').fill(two + one + two);
  await page.getByRole('button', { name: 'Detokenize', exact: true }).click();
  await expect(page.getByText('123-456-7890John Doe123-456-7890', { exact: true })).toBeVisible();
});

test('lost prepare responses reconcile only known exports and gate copying', async ({ page }) => {
  await prepare(page);
  const copy = page.getByRole('button', { name: 'Copy Sanitized Text' });
  const save = page.getByRole('button', { name: 'Download Sanitized File' });
  const next = page.getByRole('button', { name: 'Restore reply' });
  let published = 0;
  await page.route('**/api/exports', async route => {
    const response = await route.fetch();
    expect(response.ok()).toBeTruthy();
    published++;
    await route.abort();
  });
  for (let i = 1; i <= 10; i++) {
    await page.getByRole('button', { name: 'Prepare another export' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Prepare/ })).toBeEnabled();
    expect(published).toBe(i);
    if (i < 10) await expect(copy).toBeEnabled();
  }
  await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveCount(0);
  await expect(copy).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('previous preview is no longer available');
  await expect(save).toBeDisabled();
  await expect(next).toBeDisabled();
  await page.unroute('**/api/exports');
  await prepare(page);
  await next.click();
  await expect(page.getByRole('option')).toHaveCount(2);
});

test('confirmed eviction clears selection and matching preview without falling back', async ({ page }) => {
  const issued = page.waitForRequest('**/api/exports');
  const first = await prepare(page);
  const request = await issued;
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Prepare another export');
  await expect(page.getByLabel('Outgoing text', { exact: true })).not.toHaveText(first);
  const second = await page.getByLabel('Outgoing text', { exact: true }).innerText();
  await expect(page.getByRole('button', { name: 'Copy Sanitized Text' })).toBeDisabled();
  await page.getByLabel(/I reviewed the full outgoing/).check();
  await click('Restore reply');
  await click('Switch to Paste Text');
  const selector = page.getByRole('combobox');
  const reply = page.locator('textarea');
  const publish = async () => {
    const response = await page.request.post(request.url(), { data: request.postDataJSON() });
    expect(response.ok()).toBeTruthy();
  };
  for (let i = 0; i < 9; i++) await publish();
  await select(page);
  await reply.fill(first);
  await click('Detokenize');
  await expect(page.getByRole('alert')).toContainText('no longer available');
  await expect(selector).toHaveValue('');
  await expect(page.getByRole('option')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Detokenize', exact: true })).toBeDisabled();
  await expect(reply).toHaveValue(first);
  await select(page);
  await click('Detokenize');
  await expect(page.getByRole('alert')).toContainText('selected export');
  await expect(selector).toHaveValue(second.split(':')[1]);
  await reply.fill(second);
  await click('Detokenize');
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  await click('Previous Step');
  await expect(page.getByRole('button', { name: 'Copy Sanitized Text' })).toBeEnabled();
  await publish();
  await click('Restore reply');
  await select(page);
  await click('Detokenize');
  await expect(page.getByRole('alert')).toContainText('no longer available');
  await expect(selector).toHaveValue('');
  await expect(page.getByRole('option')).toHaveCount(1);
  await click('Previous Step');
  await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy Sanitized Text' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Download Sanitized File' })).toBeDisabled();
});

test('failed retention check withdraws preview and later success prunes stale choices', async ({ page }) => {
  await prepare(page);
  await page.route('**/api/session/status', route => route.abort(), { times: 1 });
  await page.route('**/api/exports', async route => {
    // Simulate other publications while the client cannot read the result.
    for (let i = 0; i < 9; i++) expect((await route.fetch()).ok()).toBeTruthy();
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Prepare another export' }).click();
  await expect(page.getByRole('alert')).toContainText('Could not verify');
  await expect(page.getByRole('button', { name: 'Restore reply' })).toBeDisabled();
  await page.getByRole('button', { name: 'Retry session check' }).click();
  await expect(page.getByRole('button', { name: 'Copy Sanitized Text' })).toBeDisabled();
  const next = page.getByRole('button', { name: 'Restore reply' });
  await expect(next).toBeEnabled();
  await prepare(page);
  await next.click();
  await expect(page.getByRole('option')).toHaveCount(2);
});

test('a suppressed restored download reports only a request and preserves the reply', async ({ page }) => {
  const reply = await prepare(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Restore a reply');
  await select(page);
  await click('Switch to Paste Text');
  await page.locator('textarea').fill(reply);
  await click('Detokenize');
  await page.evaluate(() => {
    document.addEventListener('click', event => {
      if (event.target instanceof HTMLAnchorElement && event.target.download) {
        event.preventDefault();
        document.body.dataset.suppressed = event.target.download;
      }
    });
  });
  await click('Download sensitive file');
  await expect(page.locator('body')).toHaveAttribute('data-suppressed', 'restored.txt');
  const firstNotice = await page.getByRole('status').locator('p').elementHandle();
  await click('Download sensitive file');
  expect(await firstNotice.evaluate(node => node.isConnected)).toBe(false);
  await expect(page.getByRole('status')).toContainText('Sensitive download requested');
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Check your browser');
  await expect(page.getByText(/Great Work|Process Complete|successfully saved/i)).toHaveCount(0);
  if (process.env.REVIEW_SHOTS) {
    for (const width of process.env.REVIEW_WIDTH ? [Number(process.env.REVIEW_WIDTH)] : [1366, 390]) {
      await page.setViewportSize({ width, height: 844 });
      if (width < 768) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.screenshot({ path: process.env.REVIEW_SHOTS + '/request-' + width + '.png', animations: 'disabled', fullPage: width >= 768 });
    }
  }
  await click('Finish');
  await click('Previous Step');
  await expect(page.getByText(original, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy sensitive text' })).toBeDisabled();
  await expect(page.locator('textarea')).toHaveValue(reply);
});

test('reconcile a reply without disclosing originals until exact restore', async ({ page }) => {
  const payload = await prepare(page);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async text => { document.body.dataset.copied = text; };
  });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Copy AI instruction only');
  const instruction = await page.locator('body').getAttribute('data-copied');
  expect(instruction).toContain('Preserve every');
  expect(instruction).not.toMatch(/John|123|[a-f0-9]{32}/);
  await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveText(payload);
  await click('Restore a reply');
  await select(page);
  await click('Switch to Paste Text');
  const reply = page.getByLabel('AI reply');
  const warning = page.getByRole('alert');
  const changed = payload.replace('[RF:', '[rf:');
  const fix = page.getByRole('button', { name: /Fix RF capitalization/ });
  const share = page.getByRole('button', { name: 'Copy sensitive text' });
  const ambiguous = changed + '\n' + payload.replace(':1]', ':01]');
  await reply.fill(ambiguous);
  await click('Detokenize');
  await expect(warning).toContainText('Altered or incomplete: 2');
  await expect(fix).toHaveCount(0);
  await expect(reply).toHaveValue(ambiguous);
  await reply.fill(changed);
  const rejected = page.waitForResponse('**/api/detokenize');
  await click('Detokenize');
  expect(await (await rejected).text()).not.toMatch(/detokenized_text|John|123-45|\[rf:/);
  await expect(fix).toBeVisible();
  await expect(share).toBeDisabled();
  if (process.env.REPAIR_SCREENSHOT) await page.screenshot({ path: process.env.REPAIR_SCREENSHOT, fullPage: true });
  await fix.click();
  await expect(reply).toHaveValue(payload);
  await expect(share).toBeDisabled();
  await expect(page.getByText(original, { exact: true })).toHaveCount(0);
  await click('Detokenize');
  await expect(page.getByText(original, { exact: true })).toBeVisible();
  await reply.fill(payload.split(' ')[1]);
  await click('Detokenize');
  await expect(warning).toContainText('Unused placeholders: 2');
  await expect(share).toBeEnabled();
  await reply.fill(changed);
  await expect(warning).toHaveCount(0);
  await expect(share).toBeDisabled();
});

test('retry and repeat sensitive actions by keyboard without leaving the reply', async ({ page }) => {
  const payload = await prepare(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Restore a reply').press('Enter');
  await expect(page.getByRole('heading', { name: 'Detokenize & Download' })).toBeFocused();
  await select(page);
  await button('Switch to Paste Text').press('Enter');
  const reply = page.getByLabel('AI reply');
  await reply.fill('Reply 📝\n' + payload);
  await button('Detokenize').press('Enter');
  await expect(page.getByRole('heading', { name: 'Restored text' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const result = 'Reply 📝\n' + original;
  const copy = button('Copy sensitive text');
  const download = button('Download sensitive file');
  const finish = button('Finish');
  const status = page.getByRole('status');
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error(); };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = () => {
      HTMLAnchorElement.prototype.click = click;
      throw new Error();
    };
  });
  await copy.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Failed to copy');
  await expect(copy).toBeFocused();
  await download.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Could not start');
  await expect(status).toBeEmpty();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async text => {
      document.body.dataset.writes = (document.body.dataset.writes || '') + text;
    };
  });
  for (let i = 1; i <= 2; i++) {
    await copy.press('Enter');
    await expect(status).toContainText('copied to clipboard');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-writes', result.repeat(i));
    await page.keyboard.press('Tab');
    await expect(download).toBeFocused();
    const request = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    expect(await readFile(await (await request).path(), 'utf8')).toBe(result);
    await expect(status).toContainText('download requested');
  }
  await page.keyboard.press('Tab');
  await expect(finish).toBeFocused();
  await expect(finish).toBeInViewport();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Preview hidden' })).toBeFocused();
  await button('Previous Step').press('Enter');
  await expect(reply).toHaveValue('Reply 📝\n' + payload);
  await select(page);
  await button('Detokenize').press('Enter');
  await expect(copy).toBeEnabled();
});

test('a cached restore cannot be handed off after eviction or an unavailable status', async ({ page }) => {
  const issued = page.waitForRequest('**/api/exports');
  const reply = await prepare(page);
  const request = await issued;
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Restore reply');
  await select(page);
  await click('Switch to Paste Text');
  await page.locator('textarea').fill(reply);
  await click('Detokenize');
  const result = page.getByText(original, { exact: true });
  await expect(result).toBeVisible();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { document.body.dataset.shared = 'copy'; };
    HTMLAnchorElement.prototype.click = () => { document.body.dataset.shared = 'download'; };
  });
  await page.route('**/api/session/status', route => route.abort(), { times: 1 });
  await click('Copy sensitive text');
  await expect(page.getByRole('alert')).toContainText('Could not verify');
  await expect(result).toHaveCount(0);
  await click('Retry session check');
  await select(page);
  await click('Detokenize');
  await expect(result).toBeVisible();
  for (let i = 0; i < 10; i++) {
    expect((await page.request.post(request.url(), { data: request.postDataJSON() })).ok()).toBeTruthy();
  }
  await click('Download sensitive file');
  await expect(page.getByRole('alert')).toContainText('no longer available');
  await expect(result).toHaveCount(0);
  await expect(page.getByRole('combobox')).toHaveValue('');
  expect(await page.locator('body').getAttribute('data-shared')).toBeNull();
});
