import { expect, type Page } from '@playwright/test';

export async function prepare(page: Page) {
  await page.getByRole('button', { name: 'Prepare export', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copy Sanitized Text' })).toBeEnabled();
  return page.getByLabel('Outgoing text').innerText();
}

export async function select(page: Page, index = 1) {
  await page.getByRole('combobox').selectOption({ index });
}
