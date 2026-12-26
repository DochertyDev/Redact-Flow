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
