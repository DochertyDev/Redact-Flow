import { prepare, select } from './export';
import { expect, test } from '@playwright/test';

test('review, manually redact and revert across UTF-16 boundaries', async ({ page }) => {
  const selected = '🧭e\u0301🚀';
  const original = `🙂 ${selected} SSN: 123-45-6789.`;
  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'unicode.txt', mimeType: 'text/plain', buffer: Buffer.from(original),
  });
  await page.getByRole('button', { name: 'Proceed to Sanitization' }).click();
  await page.getByRole('button', { name: 'Sanitize', exact: true }).click();
  const source = page.locator('.glass-panel.cursor-text');
  const highlights = source.locator('.token-highlight');
  await expect(highlights).toHaveText(['123-45-6789']);

  // Use a real DOM selection within the first segment of the highlighted text.
  await source.locator('span').first().evaluate((span, value) => {
    const node = span.firstChild!;
    const start = node.textContent!.indexOf(value);
    window.getSelection()!.setBaseAndExtent(node, start, node, start + value.length);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, selected);
  const input = page.getByPlaceholder(/Entity Type/);
  await input.fill('ID');
  await input.press('Enter');
  const output = page.locator('.glass-card').filter({
    has: page.getByRole('heading', { name: 'Sanitized Document' }),
  }).locator('.glass-panel');
  await expect(output).toHaveText('🙂 [ID_1] SSN: [US_SSN_1].');
  await expect(highlights).toHaveText([selected, '123-45-6789']);
  await output.getByText('[ID_1]', { exact: true }).click();
  await expect(output).toHaveText(`🙂 ${selected} SSN: [US_SSN_1].`);
  await expect(highlights).toHaveText(['123-45-6789']);
});

test('an older reply restores after adding and retiring an earlier same-type mark', async ({ page }) => {
  const original = '🙂 🧭 SSN: 123-45-6789.';
  await page.goto('/');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'session.txt', mimeType: 'text/plain', buffer: Buffer.from(original),
  });
  await page.getByRole('button', { name: 'Proceed to Sanitization' }).click();
  await page.getByRole('button', { name: 'Sanitize', exact: true }).click();
  const output = page.locator('.glass-card').filter({
    has: page.getByRole('heading', { name: 'Sanitized Document' }),
  }).locator('.glass-panel');
  await expect(output).toHaveText('🙂 🧭 SSN: [US_SSN_1].');
  await page.locator('.glass-panel.cursor-text span').first().evaluate(span => {
    const node = span.firstChild!;
    const start = node.textContent!.indexOf('🧭');
    window.getSelection()!.setBaseAndExtent(node, start, node, start + 2);
    span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const input = page.getByPlaceholder(/Entity Type/);
  await input.fill('US_SSN');
  await input.press('Enter');
  const reply = '🙂 [US_SSN_2] SSN: [US_SSN_1].';
  await expect(output).toHaveText(reply);
  const payload = await prepare(page);
  await output.getByText('[US_SSN_2]', { exact: true }).click();
  await expect(output).toHaveText('🙂 🧭 SSN: [US_SSN_1].');
  await page.getByRole('button', { name: 'Next Step' }).click();
  await select(page);
  await page.locator('input[type="file"]').setInputFiles({
    name: 'reply.txt', mimeType: 'text/plain', buffer: Buffer.from(payload),
  });
  await page.getByRole('button', { name: 'Detokenize', exact: true }).click();
  await expect(page.getByText(original, { exact: true })).toBeVisible();
});
