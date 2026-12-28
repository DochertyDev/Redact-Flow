import { prepare, select } from './export';
import { expect, test, type Page } from '@playwright/test';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const oldId = 'aaaaaaaa-0000-4000-8000-000000000001';
const newId = 'bbbbbbbb-0000-4000-8000-000000000002';
const scan = (id: string, text: string) => ({
  revision: 1, token_map_id: id, sanitized_text: '[PERSON_1]', processing_time_ms: 1,
  tokens: [{ token: '[PERSON_1]', original_value: text, start: 0, end: text.length, score: 1, entity_type: 'PERSON' }],
});

async function review(page: Page, text: string) {
  const namespace = 'c'.repeat(32);
  await page.route('**/api/session/status', route => route.fulfill({ json: { revision: 1, expires_in_ms: 60000, retained: [namespace] } }));
  await page.route('**/api/exports', route => route.fulfill({ json: {
    namespace, revision: 1, limit: 10, retained: [namespace], payload: '[RF:' + namespace + ':1]',
  } }));
  await page.locator('input[type=file]').setInputFiles({
    name: 'same.txt', mimeType: 'text/plain', buffer: Buffer.from(text),
  });
  await button(page, 'Proceed to Sanitization').click();
  await button(page, 'Sanitize').click();
}

async function switchWithPendingDelete(page: Page) {
  const release = Promise.withResolvers<void>();
  await page.route('**/api/sanitize', route => {
    const { text } = route.request().postDataJSON();
    return route.fulfill({ json: scan(text === 'old' ? oldId : newId, text) });
  });
  await page.route('**/api/tokens/' + oldId, async route => {
    await release.promise;
    await route.fulfill({ status: 500, json: { message: 'private-marker' } });
  });
  await page.goto('/');
  await review(page, 'old');
  await button(page, 'Change document').click();
  await review(page, 'new');
  await prepare(page);
  await expect(button(page, 'Restore reply')).toBeEnabled();
  return release.resolve;
}

test('switching files clears the review even if deletion fails after the next scan', async ({ page }) => {
  const release = await switchWithPendingDelete(page);
  release();
  await expect(page.getByRole('status')).toContainText('could not confirm');
  await expect(page.locator('body')).not.toContainText('private-marker');
  await expect(button(page, 'Restore reply')).toBeEnabled();
  if (process.env.CLEANUP_SCREENSHOT) await page.screenshot({ path: process.env.CLEANUP_SCREENSHOT });
  await button(page, 'Dismiss').click();
  await expect(page.getByRole('status')).toHaveCount(0);
});

test('clearing pasted input disables both paths forward', async ({ page }) => {
  await page.goto('/');
  await button(page, 'Switch to Paste Text').click();
  await page.locator('textarea').fill('old');
  await button(page, 'Clear').click();
  await expect(page.locator('textarea')).toHaveValue('');
  await expect(button(page, 'Next Step')).toBeDisabled();
  await expect(button(page, 'Proceed to Sanitization')).toBeDisabled();
});

for (const operation of ['sanitize', 'tokens/revert', 'detokenize', 'duplicate ID']) {
  test(`reset during ${operation} leaves the next session and request intact`, async ({ page }) => {
    const pending = Promise.withResolvers<void>();
    const deleted: string[] = [];
    const path = operation === 'duplicate ID' ? 'sanitize' : operation;
    await page.route('**/api/**', async route => {
      const request = route.request();
      if (request.method() === 'DELETE') {
        deleted.push(request.url().split('/').pop()!);
        return route.fulfill({ status: 404, json: { code: 'TOKEN_MAP_NOT_FOUND' } });
      }
      if (request.url().endsWith('/' + path)) await pending.promise;
      const json = path === 'detokenize' && request.url().endsWith('/detokenize')
        ? { detokenized_text: 'old reply' }
        : request.url().endsWith('/tokens/revert')
          ? { ...scan(oldId, 'old'), tokens: [], sanitized_text: 'old' }
          : scan(operation === 'duplicate ID' ? newId.toUpperCase() : oldId, 'old');
      await route.fulfill({ json });
    });
    // Use Vite's loaded URL, including any hot-reload version.
    const storeModule = page.waitForRequest(/\/src\/store\/useAppStore\.ts(\?|$)/);
    await page.goto('/');
    const storePath = (await storeModule).url();
    const started = page.waitForRequest('**/api/' + path);
    await review(page, 'old');
    if (path === 'tokens/revert') {
      await page.getByRole('button', { name: '[PERSON_1]' }).click();
      await button(page, 'Keep visible').click();
    }
    if (path === 'detokenize') {
      await prepare(page);
      await button(page, 'Restore reply').click();
      await select(page);
      await button(page, 'Switch to Paste Text').click();
      await page.locator('textarea').fill('old reply');
      await button(page, 'Detokenize').click();
    }
    await started;
    // Navigation is disabled while busy. Exercise the actual store boundary
    // directly to simulate a reset before the network response is delivered.
    await page.evaluate(async ({ storePath, newId }) => {
      const { useAppStore } = await import(storePath);
      const state = useAppStore.getState();
      state.setSelectionRange({ start: 0, end: 3 });
      state.openPopup({ text: 'old', start: 0, end: 3 });
      state.setError('old error');
      if (state.currentStep === 3) state.setCurrentDocument(null);
      else state.resetState();
      state.setCurrentDocument({ id: 'same.txt', filename: 'same.txt', mimeType: 'text/plain', text: 'new' });
      state.goToNextStep();
      state.completeReview({ revision: 1, token_map_id: newId, sanitized_text: 'new', tokens: [] });
      state.beginRequest('new pending');
    }, { storePath, newId });
    const finished = page.waitForEvent('requestfinished', r => r.url().endsWith('/' + path));
    pending.resolve();
    await finished;
    if (operation !== 'duplicate ID') await expect.poll(() => deleted).toEqual([oldId]);
    const result = await page.evaluate(async path => {
      const { useAppStore } = await import(path);
      const s = useAppStore.getState();
      return {
        currentStep: s.currentStep, tokenMapId: s.tokenMapId, sanitizedText: s.sanitizedText,
        tokens: s.tokens, issued: s.issued.size, llmOutput: s.llmOutput, detokenizedText: s.detokenizedText,
        selectionRange: s.selectionRange, popupState: s.popupState, error: s.error,
        successMessage: s.successMessage, isLoading: s.isLoading, activeRequest: !!s.activeRequest,
        revertingToken: s.revertingToken, cleanupWarning: s.cleanupWarning,
      };
    }, storePath);
    expect(result).toMatchObject({
      currentStep: 2, tokenMapId: newId, sanitizedText: 'new', tokens: [], issued: 0,
      llmOutput: '', detokenizedText: '', selectionRange: null, popupState: null,
      error: null, successMessage: null, isLoading: true, activeRequest: true,
      revertingToken: 'new pending', cleanupWarning: false,
    });
    expect(deleted).toEqual(operation === 'duplicate ID' ? [] : [oldId]);
  });
}

async function deferCopy(page: Page) {
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => new Promise<void>((resolve, reject) => {
      window.addEventListener('copy-success', () => resolve(), { once: true });
      window.addEventListener('copy-failure', () => reject(new Error()), { once: true });
    });
  });
}

for (const view of ['Sanitized', 'Detokenized']) {
  for (const outcome of ['success', 'failure']) {
    test(`${view} copy ${outcome} survives a previous map's deletion failure`, async ({ page }) => {
      const release = await switchWithPendingDelete(page);
      if (view === 'Detokenized') {
        await page.route('**/api/detokenize', route => route.fulfill({ json: { report: { altered: 0, unknown: 0, repairable: 0, first_line: 0, unused: 0, missing_repeats: 0 }, replacements: 1, detokenized_text: 'new' } }));
        await button(page, 'Restore reply').click();
        await select(page);
        await button(page, 'Switch to Paste Text').click();
        await page.locator('textarea').fill('[PERSON_1]');
        await button(page, 'Detokenize').click();
      }
      await deferCopy(page);
      await button(page, view === "Detokenized" ? "Copy sensitive text" : "Copy Sanitized Text").click();
      await expect(button(page, view === "Detokenized" ? "Download sensitive file" : "Download Sanitized File")).toBeDisabled();
      await expect(page.getByText('Copying…')).toBeVisible();
      if (view === 'Detokenized') await expect(button(page, 'Finish')).toBeDisabled();
      release();
      await expect(page.getByRole('status').filter({ hasText: 'could not confirm' })).toBeVisible();
      await page.evaluate(result => window.dispatchEvent(new Event('copy-' + result)), outcome);
      if (outcome === 'failure') {
        await expect(page.getByRole('alert')).toContainText('Failed to copy');
      } else if (view === 'Detokenized') {
        await expect(page.getByText('Sensitive restored text copied to clipboard.')).toBeVisible();
        await expect(button(page, 'Finish')).toBeEnabled();
      } else {
        await expect(page.getByText('Sanitized text copied to clipboard!')).toBeVisible();
      }
    });
  }
}

test('leaving and returning to review invalidates pending clipboard feedback', async ({ page }) => {
  const release = await switchWithPendingDelete(page);
  release();
  await expect(page.getByRole('status')).toBeVisible();
  await deferCopy(page);
  await button(page, 'Copy Sanitized Text').click();
  await button(page, 'Restore reply').click();
  await button(page, 'Previous Step').click();
  await page.evaluate(() => window.dispatchEvent(new Event('copy-failure')));
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('expiry clears restored output and ignores a dispatched clipboard completion', async ({ page }) => {
  await page.clock.install();
  await page.route('**/api/sanitize', route => route.fulfill({ json: scan(oldId, 'old') }));
  await page.route('**/api/detokenize', route => route.fulfill({ json: {
    report: { altered: 0, unknown: 0, repairable: 0, first_line: 0, unused: 0, missing_repeats: 0 },
    replacements: 1, detokenized_text: 'restored marker',
  } }));
  await page.goto('/');
  await review(page, 'old');
  const reply = await prepare(page);
  await button(page, 'Restore reply').click();
  await select(page);
  await button(page, 'Switch to Paste Text').click();
  await page.locator('textarea').fill(reply);
  await button(page, 'Detokenize').click();
  await expect(page.getByText('restored marker')).toBeVisible();
  await deferCopy(page);
  await button(page, 'Copy sensitive text').click();
  await expect(page.getByText('Copying…')).toBeVisible();
  await page.clock.fastForward(61000);
  await expect(page.getByRole('alert')).toContainText('session expired');
  await page.evaluate(() => window.dispatchEvent(new Event('copy-failure')));
  await expect(page.getByText('restored marker')).toHaveCount(0);
  await expect(page.getByRole('alert')).not.toContainText('Failed to copy');
  await expect(button(page, 'Restore reply')).toBeDisabled();
  await expect(button(page, 'Sanitize')).toBeEnabled();
});

test('an older status response cannot undo a foreground verification', async ({ page }) => {
  await page.route('**/api/sanitize', route => route.fulfill({ json: scan(oldId, 'old') }));
  await page.goto('/');
  await review(page, 'old');
  await prepare(page);
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route('**/api/session/status', async route => {
    started.resolve();
    await release.promise;
    await route.fulfill({ json: { revision: 1, expires_in_ms: 0, retained: [] } });
  }, { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await started.promise;
  await page.evaluate(() => { navigator.clipboard.writeText = async () => {}; });
  await button(page, 'Copy Sanitized Text').click();
  await expect(page.getByRole('status')).toContainText('copied');
  const done = page.waitForEvent('requestfinished', request => request.url().endsWith('/session/status'));
  release.resolve();
  await done;
  await expect(button(page, 'Copy Sanitized Text')).toBeEnabled();
  await expect(page.getByRole('timer')).toContainText('Revision 1');
});

test('revision drift withdraws approval but keeps a known retained reply restorable', async ({ page }) => {
  await page.route('**/api/sanitize', route => route.fulfill({ json: scan(oldId, 'old') }));
  await page.goto('/');
  await review(page, 'old');
  const reply = await prepare(page);
  await page.route('**/api/session/status', route => route.fulfill({ json: {
    revision: 2, expires_in_ms: 120000, retained: ['c'.repeat(32), 'a'.repeat(32)],
  } }));
  await page.route('**/api/detokenize', route => route.fulfill({ json: {
    report: { altered: 0, unknown: 0, repairable: 0, first_line: 0, unused: 0, missing_repeats: 0 },
    replacements: 1, detokenized_text: 'restored marker',
  } }));
  await button(page, 'Copy Sanitized Text').click();
  await expect(page.getByRole('timer')).toContainText('Revision 2');
  await expect(page.getByLabel('Outgoing text', { exact: true })).toHaveCount(0);
  await button(page, 'Restore reply').click();
  await expect(page.getByRole('option')).toHaveCount(2);
  await select(page);
  await button(page, 'Switch to Paste Text').click();
  await page.locator('textarea').fill(reply);
  await button(page, 'Detokenize').click();
  await expect(page.getByText('restored marker')).toBeVisible();
});
