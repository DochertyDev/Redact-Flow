import { prepare, select } from './export';
import { test, expect, type Page } from '@playwright/test';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const upload = (page: Page, text: string) => page.locator('input[type=file]').setInputFiles({
  name: 'sample.txt', mimeType: 'text/plain', buffer: Buffer.from(text),
});

test('replacement and failed scans block both exports until successful retry', async ({ page }) => {
  await page.goto('/');
  await upload(page, 'synthetic@example.com');
  await button(page, 'Proceed to Sanitization').click();
  const sanitize = button(page, 'Sanitize');
  const next = button(page, 'Restore reply');
  await sanitize.click();
  await expect(page.getByText('[EMAIL_ADDRESS_1]').first()).toBeVisible();
  await button(page, 'Change document').click();
  await upload(page, 'hello there');
  await button(page, 'Proceed to Sanitization').click();
  const alert = page.getByRole('alert');
  for (const failure of ['network', 'rejected', 'partial']) {
    await page.route('**/api/sanitize', route => {
      if (failure === 'network') return route.abort();
      if (failure === 'partial') return route.fulfill({ json: {
        token_map_id: '00000000-0000-4000-8000-000000000001',
        tokens: [], sanitized_text: 'hello', processing_time_ms: 1,
      } });
      return route.fulfill({ status: 422, json: {
        code: 'INVALID_REQUEST', message: 'private-marker', details: { value: 'private-marker' },
      } });
    }, { times: 1 });
    await expect(next).toBeDisabled();
    await sanitize.click();
    await expect(alert).toContainText(/try again/i);
    await expect(alert).not.toContainText('private-marker');
    if (failure === 'network') await expect(alert).toContainText('backend is running');
    if (failure === 'rejected') await expect(alert).toContainText('rejected');
    await expect(page.getByRole('region', { name: 'Original text' })).toHaveText('hello there');
    await expect(page.getByText('Masked draft', { exact: true })).toHaveCount(0);
    for (const action of ['Copy Sanitized Text', 'Download Sanitized File']) {
      await expect(button(page, action)).toHaveCount(0);
    }
    await expect(next).toBeDisabled();
  }
  await sanitize.click();
  await expect(alert).toHaveCount(0);
  await prepare(page);
  await expect(button(page, 'Download Sanitized File')).toBeEnabled();
  await expect(next).toBeEnabled();
});

test('file and paste limits count Unicode points and block both ways forward', async ({ page }) => {
  await page.goto('/');
  const limit = 'x'.repeat(999999) + '🙂';
  const proceed = button(page, 'Proceed to Sanitization');
  await upload(page, limit);
  await expect(proceed).toBeEnabled();
  await upload(page, limit + 'x');
  await expect(page.getByRole('alert')).toContainText('1,000,000');
  await expect(proceed).toBeDisabled();
  await expect(button(page, 'Next Step')).toBeDisabled();
  await button(page, 'Switch to Paste Text').click();
  await page.locator('textarea').fill(limit + 'x');
  await expect(page.getByRole('alert')).toContainText('1,000,000');
  await expect(proceed).toBeDisabled();
  await expect(button(page, 'Next Step')).toBeDisabled();
  await page.locator('textarea').fill(limit);
  await expect(proceed).toBeEnabled();
});

test('editing, retrying and expiry invalidate restored output', async ({ page }) => {
  await page.goto('/');
  await upload(page, 'synthetic@example.com');
  await button(page, 'Proceed to Sanitization').click();
  const scan = page.waitForResponse('**/api/sanitize');
  await button(page, 'Sanitize').click();
  const response = await scan;
  const { token_map_id } = await response.json();
  const payload = await prepare(page);
  await button(page, 'Restore reply').click();
  await select(page);
  await button(page, 'Switch to Paste Text').click();
  await page.locator('textarea').fill(payload);
  const restore = button(page, 'Detokenize');
  const download = button(page, 'Download sensitive file');
  await restore.click();
  await expect(download).toBeEnabled();
  await page.locator('textarea').fill('reply ' + payload);
  await expect(download).toBeDisabled();
  await expect(button(page, 'Copy sensitive text')).toBeDisabled();
  await restore.click();
  await expect(download).toBeEnabled();
  // Delete this synthetic map to exercise the actual missing/expired response.
  const removed = await page.request.delete(new URL('tokens/' + token_map_id, response.url()).href);
  expect(removed.ok()).toBeTruthy();
  await restore.click();
  await expect(page.getByRole('alert')).toContainText(/expired/i);
  await expect(page.getByText('reply synthetic@example.com', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Original text' })).toBeVisible();
  await expect(button(page, 'Restore reply')).toBeDisabled();
  await button(page, 'Sanitize').click();
  await prepare(page);
  await expect(button(page, 'Restore reply')).toBeEnabled();
});

test('a pending or failed review change cannot export the previous scan', async ({ page }) => {
  await page.goto('/');
  await upload(page, 'synthetic@example.com');
  await button(page, 'Proceed to Sanitization').click();
  await button(page, 'Sanitize').click();
  const copy = button(page, 'Copy Sanitized Text');
  const download = button(page, 'Download Sanitized File');
  await prepare(page);
  await expect(copy).toBeEnabled();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/tokens/revert', async route => {
    await pending;
    await route.abort();
  });
  await page.getByText('[EMAIL_ADDRESS_1]', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Keep visible' }).click();
  await expect(copy).toBeDisabled();
  await expect(page.getByText('[EMAIL_ADDRESS_1]', { exact: true })).not.toBeVisible();
  await expect(download).toBeDisabled();
  await expect(button(page, 'Change document')).toBeDisabled();
  if (process.env.PENDING_SCREENSHOT) {
    await page.screenshot({ path: process.env.PENDING_SCREENSHOT });
  }
  await expect(button(page, 'Restore reply')).toBeDisabled();
  release();
  await expect(page.getByRole('alert')).toContainText('Sanitize again');
  await expect(copy).toHaveCount(0);
  await expect(download).toHaveCount(0);
  await expect(button(page, 'Sanitize')).toBeEnabled();
});

test('overlapping reads cannot replace a newer reply during restoration', async ({ page }) => {
  await page.goto('/');
  await upload(page, 'synthetic@example.com');
  await button(page, 'Proceed to Sanitization').click();
  await button(page, 'Sanitize').click();
  const payload = await prepare(page);
  await button(page, 'Restore reply').click();
  await select(page);
  const input = page.locator('input[type=file]');
  await input.evaluate((element, payload) => {
    const fileInput = element as HTMLInputElement;
    // Queue both change events before React disables the input.
    FileReader.prototype.readAsText = function(file: File) {
      window.addEventListener(file.name, () => {
        Object.defineProperty(this, 'result', { value: file.name === 'newer.txt' ? payload : file.name });
        this.dispatchEvent(new ProgressEvent('load'));
      }, { once: true });
    };
    for (const name of ['older.txt', 'newer.txt']) {
      const transfer = new DataTransfer();
      transfer.items.add(new File([name], name, { type: 'text/plain' }));
      fileInput.files = transfer.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, payload);
  await page.evaluate(() => window.dispatchEvent(new Event('newer.txt')));
  const restore = button(page, 'Detokenize');
  await expect(restore).toBeEnabled();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/detokenize', async route => {
    await wait;
    await route.continue();
  });
  const request = page.waitForRequest('**/api/detokenize');
  await restore.click();
  await request;
  await page.evaluate(() => window.dispatchEvent(new Event('older.txt')));
  await expect.soft(button(page, 'Detokenizing...')).toBeDisabled();
  release();
  await expect(button(page, 'Download sensitive file')).toBeEnabled();
  await expect(page.getByText('older.txt', { exact: true })).toHaveCount(0);
});

test('a same-map manual response missing the selection blocks sharing', async ({ page }) => {
  await page.goto('/');
  await upload(page, 'sample');
  await button(page, 'Proceed to Sanitization').click();
  const scan = page.waitForResponse('**/api/sanitize');
  await button(page, 'Sanitize').click();
  const original = await (await scan).json();
  expect(original.tokens).toEqual([]);
  await page.route('**/api/tokens/manual', route => route.fulfill({ json: original }));
  await prepare(page);
  await page.getByRole('region', { name: 'Original text' }).locator('span').first().evaluate(span => {
    window.getSelection()!.selectAllChildren(span);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const input = page.getByPlaceholder(/Entity Type/);
  await input.fill('ID');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Sanitize again');
  await expect(button(page, 'Restore reply')).toBeDisabled();
  await expect(button(page, 'Copy Sanitized Text')).toHaveCount(0);
  await expect(button(page, 'Download Sanitized File')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Original text' })).toHaveText('sample');
});

test('a revert that renumbers a retained token blocks export', async ({ page }) => {
  await page.goto('/');
  await upload(page, 'one@example.com two@example.com');
  await button(page, 'Proceed to Sanitization').click();
  await button(page, 'Sanitize').click();
  await prepare(page);
  await page.route('**/api/tokens/revert', async route => {
    const response = await route.fetch();
    const data = await response.json();
    expect(data.sanitized_text).toBe('one@example.com [EMAIL_ADDRESS_2]');
    data.tokens[0].token = '[EMAIL_ADDRESS_1]';
    data.sanitized_text = 'one@example.com [EMAIL_ADDRESS_1]';
    await route.fulfill({ response, json: data });
  });
  await page.getByText('[EMAIL_ADDRESS_1]', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Keep visible' }).click();
  await expect(page.getByRole('alert')).toContainText('Sanitize again');
  await expect(button(page, 'Restore reply')).toBeDisabled();
  await expect(button(page, 'Copy Sanitized Text')).toHaveCount(0);
  await expect(button(page, 'Download Sanitized File')).toHaveCount(0);
});

test('only issued occurrences can revert and an earlier export still restores', async ({ page }) => {
  const original = '🙂 [ID_1] pilot pilot';
  await page.goto('/');
  await upload(page, original);
  await button(page, 'Proceed to Sanitization').click();
  await button(page, 'Sanitize').click();
  await prepare(page);
  await page.getByRole('region', { name: 'Original text' }).locator('span').first().evaluate(span => {
    const node = span.firstChild!;
    const start = node.textContent!.indexOf('pilot');
    window.getSelection()!.setBaseAndExtent(node, start, node, start + 5);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const input = page.getByPlaceholder(/Entity Type/);
  await input.fill('ID');
  await input.press('Enter');
  const output = page.getByRole('region', { name: 'Masked draft' });
  const exported = '🙂 [ID_1] [ID_2] [ID_2]';
  await expect(output).toHaveText(exported);
  await expect(output.getByRole('button')).toHaveText(['[ID_2]', '[ID_2]']);
  const reverts: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/tokens/revert')) reverts.push(request.postDataJSON().token);
  });
  // Click the literal's actual text, even though it has no wrapper element.
  const point = await output.evaluate(element => {
    const node = element.firstChild!;
    const start = node.textContent!.indexOf('[ID_1]');
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + 6);
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  const payload = await prepare(page);
  await output.getByText('[ID_2]', { exact: true }).last().click();
  await page.getByRole('button', { name: 'Keep all 2 visible' }).click();
  await expect(output).toHaveText(original);
  expect(reverts).toEqual(['[ID_2]']);
  await button(page, 'Restore reply').click();
  await select(page, 2);
  await upload(page, payload);
  await button(page, 'Detokenize').click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
});

test('a manual response cannot reuse a retired placeholder for a different value', async ({ page }) => {
  await page.goto('/');
  await upload(page, 'sample pilot@example.com');
  await button(page, 'Proceed to Sanitization').click();
  await button(page, 'Sanitize').click();
  await page.getByText('[EMAIL_ADDRESS_1]', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Keep visible' }).click();
  const source = page.getByRole('region', { name: 'Original text' });
  await expect(source.getByRole('button')).toHaveCount(0);
  await expect(button(page, 'Prepare export')).toBeDisabled();
  await page.getByLabel('Keep all listed text visible').check();
  await prepare(page);
  await page.route('**/api/tokens/manual', async route => {
    const response = await route.fetch();
    const data = await response.json();
    expect(data.sanitized_text).toBe('[EMAIL_ADDRESS_2] pilot@example.com');
    data.tokens[0].token = '[EMAIL_ADDRESS_1]';
    data.sanitized_text = '[EMAIL_ADDRESS_1] pilot@example.com';
    await route.fulfill({ response, json: data });
  });
  await source.locator('span').first().evaluate(span => {
    const node = span.firstChild!;
    window.getSelection()!.setBaseAndExtent(node, 0, node, 6);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const input = page.getByPlaceholder(/Entity Type/);
  await input.fill('EMAIL_ADDRESS');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Sanitize again');
  await expect(button(page, 'Restore reply')).toBeDisabled();
  await expect(button(page, 'Copy Sanitized Text')).toHaveCount(0);
  await expect(button(page, 'Download Sanitized File')).toHaveCount(0);
});
