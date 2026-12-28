import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const approval = (page: Page) => page.getByLabel(/I reviewed the full outgoing/);

async function scan(page: Page, text: string) {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({
    name: 'filename-marker.txt', mimeType: 'text/plain', buffer: Buffer.from(text),
  });
  await button(page, 'Proceed to Sanitization').click();
  await button(page, 'Sanitize').click();
  await expect(page.getByRole('region', { name: 'Export review' })).toBeVisible();
}

test('only approved plain text reaches the clipboard and file, including whitespace', async ({ page }) => {
  const hidden = 'hidden-marker@example.com';
  const source = '  🧭 e\u0301\t\n\nContact ' + hidden + '  \n';
  await scan(page, source);
  const copy = button(page, 'Copy Sanitized Text');
  const save = button(page, 'Download Sanitized File');
  const prepare = button(page, 'Prepare export');
  await expect(prepare).toBeDisabled();
  await page.getByLabel('Mask all highlighted matches').check();
  await prepare.click();
  const preview = page.getByLabel('Outgoing text', { exact: true });
  await expect(preview).toBeVisible();
  const payload = (await preview.textContent())!;
  expect(payload).toMatch(/^ {2}🧭 e\u0301\t\n\nContact \[RF:[0-9a-f]{32}:1\] {2}\n$/);
  await expect(copy).toBeDisabled();
  await expect(save).toBeDisabled();
  await approval(page).check();
  if (process.env.REVIEW_SHOTS) {
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 2100 : 1400 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: process.env.REVIEW_SHOTS + '/' + width + '.png', fullPage: true, animations: 'disabled' });
    }
  }
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied'); };
  });
  await copy.click();
  await expect(page.getByRole('alert')).toContainText('Failed to copy');
  await expect(approval(page)).toBeChecked();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async text => { document.body.dataset.copied = text; };
  });
  // Starting verification clears the previous denial before any clipboard write.
  const release = Promise.withResolvers<void>();
  const verified = Promise.withResolvers<void>();
  await page.route('**/api/session/status', async route => {
    const response = await route.fetch();
    verified.resolve();
    await release.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  await copy.click();
  await verified.promise;
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await page.locator('body').getAttribute('data-copied')).toBeNull();
  await expect(save).toBeDisabled();
  release.resolve();
  await expect(page.getByRole('status')).toContainText('Sanitized text copied to clipboard!');
  expect(await page.locator('body').getAttribute('data-copied')).toBe(payload);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const download = page.waitForEvent('download');
  await save.click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('sanitized.txt');
  expect(await readFile(await file.path(), 'utf8')).toBe(payload);
  await page.evaluate(() => { URL.createObjectURL = () => { throw new Error(); }; });
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Could not start');
  await expect(copy).toBeEnabled();

  await page.getByRole('button', { name: '[EMAIL_ADDRESS_1]' }).click();
  await page.getByRole('button', { name: 'Keep visible' }).click();
  await expect(preview).toHaveCount(0);
  await expect(approval(page)).not.toBeChecked();
  await expect(copy).toBeDisabled();
  await expect(prepare).toBeDisabled();
  await expect(page.getByText(/1 unresolved/)).toBeVisible();
  const keep = page.getByLabel('Keep all listed text visible');
  await keep.check();
  await expect(page.getByText(/1 kept visible/)).toBeVisible();
  await prepare.click();
  await expect(preview).toBeVisible();
  expect(await preview.textContent()).toBe(source);
  await expect(copy).toBeDisabled();
  await approval(page).check();
  await expect(copy).toBeEnabled();
  await keep.uncheck();
  await expect(copy).toBeDisabled();
  await expect(preview).toHaveCount(0);
});

test('zero findings still require approval and reset forgets it', async ({ page }) => {
  const source = 'hello there';
  await scan(page, source);
  for (let i = 0; i < 2; i++) {
    await expect(page.getByText(/No matches found/)).toBeVisible();
    await button(page, 'Prepare export').click();
    await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveText(source);
    await expect(button(page, 'Copy Sanitized Text')).toBeDisabled();
    await expect(button(page, 'Download Sanitized File')).toBeDisabled();
    await approval(page).check();
    await expect(button(page, 'Copy Sanitized Text')).toBeEnabled();
    await button(page, 'Change document').click();
    await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveCount(0);
    if (!i) {
      await page.locator('input[type=file]').setInputFiles({
        name: 'same.txt', mimeType: 'text/plain', buffer: Buffer.from(source),
      });
      await button(page, 'Proceed to Sanitization').click();
      await button(page, 'Sanitize').click();
    }
  }
});

for (const stage of ['exports', 'session/status']) {
  test('late ' + stage + ' response cannot revive an approved session', async ({ page }) => {
    const moduleRequest = page.waitForRequest(/\/src\/store\/useAppStore\.ts(\?|$)/);
    await scan(page, 'hello there');
    const storePath = (await moduleRequest).url();
    await button(page, 'Prepare export').click();
    await approval(page).check();
    const release = Promise.withResolvers<void>();
    const paused = Promise.withResolvers<void>();
    if (stage === 'session/status') await page.route('**/api/exports', route => route.abort());
    await page.route('**/api/' + stage, async route => {
      const response = await route.fetch();
      paused.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    await button(page, 'Prepare another export').click();
    await paused.promise;
    await expect(button(page, 'Copy Sanitized Text')).toBeDisabled();
    await expect(button(page, 'Download Sanitized File')).toBeDisabled();
    await page.evaluate(async path => (await import(path)).useAppStore.getState().resetState(), storePath);
    const finished = page.waitForEvent('requestfinished', request => request.url().endsWith('/' + stage));
    release.resolve();
    await finished;
    expect(await page.evaluate(async path => {
      const { approved, prepared, exports, error } = (await import(path)).useAppStore.getState();
      return { approved, prepared, exports, error };
    }, storePath)).toEqual({ approved: null, prepared: null, exports: [], error: null });
  });
}

test('masking part of a reverted match leaves both visible fragments unresolved', async ({ page }) => {
  await scan(page, 'pilot@example.com');
  await page.getByRole('button', { name: '[EMAIL_ADDRESS_1]' }).click();
  await page.getByRole('button', { name: 'Keep visible' }).click();
  await page.getByLabel('Keep all listed text visible').check();
  await button(page, 'Prepare export').click();
  await approval(page).check();
  await page.getByLabel('Original text', { exact: true }).locator('span').first().evaluate(span => {
    const node = span.firstChild!;
    window.getSelection()!.setBaseAndExtent(node, 6, node, 13);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const input = page.getByPlaceholder(/Entity Type/);
  await input.fill('ID');
  await input.press('Enter');
  const review = page.getByRole('region', { name: 'Export review' });
  await expect(review.getByRole('listitem')).toHaveText(['pilot@', '.com']);
  await expect(approval(page)).not.toBeChecked();
  await expect(button(page, 'Copy Sanitized Text')).toBeDisabled();
  await page.getByLabel('Mask all highlighted matches').check();
  await expect(button(page, 'Prepare export')).toBeDisabled();
  await expect(review.getByText(/2 unresolved/)).toBeVisible();
});

for (const scenario of ['deleted', 'expired', 'evicted', 'offline', 'invalid', 'late']) {
  test('handoff refuses ' + scenario + ' retention', async ({ page }) => {
    test.skip(scenario === 'expired' && process.env.TOKEN_MAP_TTL_SECONDS !== '6',
      'Run with TOKEN_MAP_TTL_SECONDS=6 to exercise real expiry.');
    const moduleRequest = page.waitForRequest(/\/src\/store\/useAppStore\.ts(\?|$)/);
    await scan(page, 'hello there');
    const storePath = (await moduleRequest).url();
    const issued = page.waitForRequest('**/api/exports');
    await button(page, 'Prepare export').click();
    await approval(page).check();
    const request = await issued;
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { document.body.dataset.shared = 'copy'; };
      HTMLAnchorElement.prototype.click = () => { document.body.dataset.shared = 'download'; };
    });
    const pause = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const endpoint = '**/api/session/status';
    if (scenario === 'expired') {
      await page.waitForTimeout(6100);
    } else if (scenario === 'deleted') {
      const url = new URL('tokens/' + request.postDataJSON().token_map_id, request.url());
      expect((await page.request.delete(url.href)).ok()).toBeTruthy();
    } else if (scenario === 'evicted') {
      for (let i = 0; i < 10; i++) {
        expect((await page.request.post(request.url(), { data: request.postDataJSON() })).ok()).toBeTruthy();
      }
    } else if (scenario === 'late') {
      await page.route(endpoint, async route => {
        const response = await route.fetch();
        pause.resolve();
        await release.promise;
        await route.fulfill({ response });
      });
    } else {
      await page.route(endpoint, route => scenario === 'offline' ? route.abort() : route.fulfill({ json: ['invalid'] }));
    }

    const copy = button(page, 'Copy Sanitized Text');
    const download = button(page, 'Download Sanitized File');
    if (scenario !== 'expired') await (['invalid', 'evicted'].includes(scenario) ? download : copy).click();
    if (scenario === 'late') {
      await pause.promise;
      await expect(copy).toBeDisabled();
      await expect(download).toBeDisabled();
      await expect(button(page, 'Prepare another export')).toBeDisabled();
      await page.evaluate(async path => (await import(path)).useAppStore.getState().resetState(), storePath);
      const finished = page.waitForEvent('requestfinished', r => r.url().endsWith('/session/status'));
      release.resolve();
      await finished;
      await expect(page.getByRole('alert')).toHaveCount(0);
    } else {
      await expect(page.getByRole('alert')).toContainText(
        scenario === 'deleted' || scenario === 'expired' ? 'session expired' :
          scenario === 'evicted' ? 'no longer available' : 'Could not verify');
      await expect(page.getByLabel('Original text', { exact: true })).toHaveText('hello there');
    }
    await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(async path => (await import(path)).useAppStore.getState().approved, storePath)).toBeNull();
    expect(await page.locator('body').getAttribute('data-shared')).toBeNull();
  });
}

test('reserved literals survive approval, file handoff and exact restoration', async ({ page }) => {
  // Decimal scripts added in Unicode 15, 16 and 17, including a mixed run.
  const bare = 'aBcDeF'.repeat(5) + 'ab\u001c：\u2009';
  const recent = bare + '\u{11de0}\u{11f51}\u{10d42}٣4';
  const literals = [
    '[RF:example:1]', '［RF:example:1］', '{RF:example:1}', '<R\u0085f ：example>',
    '[ID_1]', 'RF:abcdefabcdefabcd', 'abcdefabcdefabcdefabcdefabcdefab:٣', '［RF:example:1］',
    recent, bare + '0', recent,
  ];
  const prefix = '  🧭 e\u0301\t\r\n' + bare + '²\ufeff ';
  const source = prefix + literals.join('  ') + '\rcontact@example.com\n ';
  await scan(page, source);
  await page.getByLabel('Mask all highlighted matches').check();
  const prepared = page.waitForResponse('**/api/exports');
  await button(page, 'Prepare export').click();
  const response = await prepared;
  expect(response.status()).toBe(200);
  const { namespace, payload } = await response.json();
  const token = (n: number) => '[RF:' + namespace + ':' + n + ']';
  expect(payload).toBe(prefix + [1, 2, 3, 4, 5, 6, 7, 2, 8, 9, 8].map(token).join('  ') + '\r' + token(10) + '\n ');
  const preview = page.getByLabel('Outgoing text', { exact: true });
  await expect(preview).toBeVisible();
  expect(await preview.textContent()).toBe(payload);
  const save = button(page, 'Download Sanitized File');
  await expect(save).toBeDisabled();
  await approval(page).check();
  const outgoing = page.waitForEvent('download');
  await save.click();
  const bytes = await readFile(await (await outgoing).path());
  expect(bytes).toEqual(Buffer.from(payload));
  await button(page, 'Restore a reply').click();
  await page.getByRole('combobox').selectOption(namespace);
  const upload = page.locator('input[type=file]');
  const restore = button(page, 'Detokenize');
  const download = button(page, 'Download sensitive file');
  for (const bad of [recent, '{RF:broken}', '[RF:' + (namespace[0] === 'a' ? 'b' : 'a').repeat(32) + ':1]']) {
    await upload.setInputFiles({ name: 'reply.txt', mimeType: 'text/plain', buffer: Buffer.from(token(10) + '\r\r' + bad) });
    await restore.click();
    await expect(page.getByRole('alert')).toContainText('Nothing restored · Check line 3');
    await expect(download).toBeDisabled();
    await button(page, 'Remove').click();
  }
  await upload.setInputFiles({ name: 'reply.txt', mimeType: 'text/plain', buffer: bytes });
  await restore.click();
  const restored = page.waitForEvent('download');
  await download.click();
  expect(await readFile(await (await restored).path())).toEqual(Buffer.from(source));
});

test('reserved literals cannot bypass independent outgoing verification', async ({ page }) => {
  await scan(page, '  ［RF:example:1］ {RF:example:1}  ');
  await page.route('**/api/exports', async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, payload: data.payload.trimEnd() } });
  });
  await button(page, 'Prepare export').click();
  await expect(page.getByRole('alert')).toContainText('Processing failed');
  await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveCount(0);
  await expect(approval(page)).toBeDisabled();
  await expect(button(page, 'Download Sanitized File')).toBeDisabled();
});
