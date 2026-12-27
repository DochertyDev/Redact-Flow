import { expect, type Page } from '@playwright/test';

export async function prepare(page: Page) {
  await expect(page.getByRole('region', { name: 'Export review' })).toBeVisible();
  const mask = page.getByLabel('Mask all highlighted matches');
  if (await mask.count()) await mask.check();
  await page.getByRole('button', { name: 'Prepare export', exact: true }).click();
  await page.getByLabel(/I reviewed the full outgoing/).check();
  await expect(page.getByRole('button', { name: 'Copy Sanitized Text' })).toBeEnabled();
  return page.getByLabel('Outgoing text', { exact: true }).innerText();
}

export async function select(page: Page, index = 1) {
  await page.getByRole('combobox').selectOption({ index });
}
