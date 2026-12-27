import { expect, test, type Page } from '@playwright/test';

const email = 'mira@example.com';
const original = "Hello,\r\n\r\nI'd like to change my ferry booking for May. My reservation is for two passengers and a small boat, the blue finch.\r\n\r\nCould we take the last ferry on Friday? Our return trip can stay the same.\r\n\r\nPlease reply to " + email + " and send the new ticket to " + email + ".\r\n\r\nThanks for your help.\t ";

async function scan(page: Page, text: string) {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({
    name: 'Ferry booking.txt', mimeType: 'text/plain', buffer: Buffer.from(text),
  });
  await page.getByRole('button', { name: 'Proceed to Sanitization' }).click();
  await expect(page.getByRole('heading', { name: 'Ferry booking.txt' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Change document' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Restore reply' })).toBeDisabled();
  await page.getByRole('button', { name: 'Sanitize', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Export review' })).toBeVisible();
  return page.getByRole('region', { name: 'Original text' });
}

for (const phone of [false, true]) {
  test.describe(phone ? 'Galaxy size' : 'Desktop', () => {
    test.use({ viewport: phone ? { width: 360, height: 780 } : { width: 1360, height: 900 }, hasTouch: phone });
    test('selecting is reversible before committing a change to all matching mentions', async ({ page }) => {
      const requests: string[] = [];
      page.on('request', req => { if (req.url().endsWith('/tokens/revert')) requests.push(req.url()); });
      const source = await scan(page, original);
      expect(await source.textContent()).toBe(original);
      const mentions = source.getByRole('button', { name: email });
      await expect(mentions).toHaveCount(2);
      if (phone) await mentions.last().tap();
      else await mentions.last().press('Enter');
      await expect(mentions.last()).toHaveAttribute('aria-pressed', 'true');
      const keep = page.getByRole('button', { name: 'Keep all 2 visible' });
      await expect(keep).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
      if (process.env.FOCUS_SCREENSHOTS) {
        await page.screenshot({ path: process.env.FOCUS_SCREENSHOTS + (phone ? '/phone.png' : '/desktop.png') });
      }
      await page.getByRole('button', { name: /\d+ hidden/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: /mira@example.com/ }).click();
      await expect(mentions.first()).toBeFocused();
      expect(requests).toHaveLength(0);
      if (phone) await keep.tap();
      else await keep.press('Enter');
      await expect(mentions).toHaveCount(0);
      expect(requests).toHaveLength(1);
      expect(await source.textContent()).toBe(original);
      await expect(page.getByLabel('Keep all listed text visible')).not.toBeChecked();
      await expect(page.getByRole('button', { name: 'Prepare export' })).toBeDisabled();
    });
  });
}

test('keyboard selection keeps original offsets after CRLF and emoji, supports cancel and explicit apply', async ({ page }) => {
  const source = await scan(page, '🙂\r\npilot');
  const manual = page.getByRole('button', { name: 'Hide selection' });
  for (const cancel of [true, false]) {
    await manual.press('Enter');
    const field = page.getByRole('textbox', { name: 'Select missed text' });
    await expect(field).toBeFocused();
    await field.press('Control+End');
    await field.press('Shift+Home');
    await field.press('Enter');
    const input = page.getByLabel('Entity type');
    await expect(input).toBeFocused();
    if (cancel) {
      await input.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(manual).toBeFocused();
      await expect(source.getByRole('button')).toHaveCount(0);
    } else {
      await input.fill('ID');
      await input.press('Enter');
      await expect(source.getByRole('button', { name: 'pilot' })).toBeVisible();
      expect(await source.textContent()).toBe('🙂\r\npilot');
    }
  }
});
