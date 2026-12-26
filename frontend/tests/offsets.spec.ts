import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { apiService } from '../src/services/api';
import { highlightTokens } from '../src/utils/textHighlighter';

const requests: unknown[] = [];
let tokens: object[];
let sanitized = '';
const mapId = '00000000-0000-4000-8000-000000000001';
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  requests.push(JSON.parse(body));
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify({ revision: 1, tokens, token_map_id: mapId, sanitized_text: sanitized, processing_time_ms: 1 }));
});

test.beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  apiService.setBaseURL(`http://127.0.0.1:${address.port}`);
});
test.afterAll(() => { server.close(); });
test.beforeEach(() => { requests.length = 0; });

for (const value of ['A𐐀e\u0301🧭', 'café']) {
  const prefix = value === 'café' ? '中文 ' : '🙂 ';
  const text = prefix + value + ' ' + value + (value === 'café' ? '' : '🚀');
  const start = text.lastIndexOf(value);
  const end = start + value.length;
  const points = (s: string) => Array.from(s).length;
  const spans = [prefix, text.slice(0, start)].map(before => ({
    token: '[ID_1]', original_value: value, entity_type: 'ID', score: 1,
    start: points(before), end: points(before + value),
  }));

  test(`sanitize and revert highlight exact occurrences of ${value}`, async () => {
    tokens = spans;
    sanitized = text.replaceAll(value, '[ID_1]');
    const result = await apiService.sanitize(text);
    const segments = highlightTokens(text, result.tokens);
    expect(segments.filter(s => s.isToken).map(s => s.text)).toEqual([value, value]);
    const other = { token: '[OTHER_1]', originalValue: prefix.trim(), entityType: 'OTHER',
      start: 0, end: prefix.trim().length, score: 1 };
    const reverted = await apiService.revertToken(mapId, other.token, text, [other, ...result.tokens]);
    expect(reverted.tokens[1]).toMatchObject({ start, end });
  });

  test(`manual selection of second ${value} uses code points on the wire`, async () => {
    tokens = spans;
    sanitized = text.replaceAll(value, '[ID_1]');
    const result = await apiService.manualTokenize(mapId, value, 'ID', start, end, text, []);
    expect(requests).toEqual([{
      token_map_id: mapId, text_to_tokenize: value, entity_type: 'ID',
      start: spans[1].start, end: spans[1].end,
    }]);
    expect(result.tokens[1]).toMatchObject({ start, end });
  });
}

test('reject invalid selections before sending anything', async () => {
  tokens = [];
  const text = '🙂AB';
  for (const [start, end] of [[0, 1], [1, 2], [-1, 2], [2, 5], [2, 2], [3, 2], [2.5, 4]]) {
    await expect(apiService.manualTokenize(mapId, text.slice(start, end), 'ID', start, end, text, [])).rejects.toThrow();
  }
  await expect(apiService.manualTokenize(mapId, 'B', 'ID', 2, 3, text, [])).rejects.toThrow();
  expect(requests).toEqual([]);
});

test('reject malformed or mismatched response spans', async () => {
  for (const [start, end] of [[-1, 2], [1, 4], [2, 1], [1, 1], [1.5, 2], [2, 3]]) {
    tokens = [{ start, end, original_value: 'A' }];
    await expect(apiService.sanitize('🙂AB')).rejects.toThrow();
  }
});

test('reject no-op, missing, or foreign-map edits even when reconstruction matches', async () => {
  const text = 'sample other';
  const rejected = (edit: Promise<unknown>) => edit.then(() => false, () => true);
  const previous = { token: '[ID_1]', originalValue: 'other', entityType: 'ID', start: 7, end: 12, score: 1 };
  const foreign = '00000000-0000-4000-8000-000000000002';
  const manual = () => apiService.manualTokenize(mapId, 'sample', 'ID', 0, 6, text, [previous]);
  tokens = [{ ...previous, original_value: 'other', entity_type: 'ID' }];
  sanitized = 'sample [ID_1]';
  expect.soft(await rejected(manual())).toBe(true);
  expect.soft(await rejected(apiService.revertToken(mapId, previous.token, text, [previous]))).toBe(true);
  tokens = [];
  sanitized = text;
  expect.soft(await rejected(apiService.manualTokenize(mapId, 'sample', 'ID', 0, 6, text, []))).toBe(true);
  expect.soft(await rejected(apiService.revertToken(foreign, previous.token, text, [previous]))).toBe(true);
  const first = { ...previous, token: '[ID_2]', originalValue: 'sample', start: 0, end: 6 };
  expect.soft(await rejected(apiService.revertToken(mapId, first.token, text, [first, previous]))).toBe(true);
  tokens = [{ token: '[ID_1]', original_value: 'sample', entity_type: 'ID', start: 0, end: 6, score: 1 }];
  sanitized = '[ID_1] other';
  expect.soft(await rejected(manual())).toBe(true);
  expect.soft(await rejected(apiService.manualTokenize(foreign, 'sample', 'ID', 0, 6, text, []))).toBe(true);
});

test('revert removes every intended occurrence and rejects unrelated renumbering', async () => {
  const text = 'one two one';
  const first = { token: '[ID_1]', originalValue: 'one', entityType: 'ID', start: 0, end: 3, score: 1 };
  const prior = [first, { ...first, token: '[ID_2]', originalValue: 'two', start: 4, end: 7 },
    { ...first, start: 8, end: 11 }];
  tokens = [{ token: '[ID_1]', original_value: 'two', entity_type: 'ID', start: 4, end: 7, score: 1 }];
  sanitized = 'one [ID_1] one';
  const revert = () => apiService.revertToken(mapId, first.token, text, prior);
  await expect(revert()).rejects.toThrow();
  tokens[0] = { ...tokens[0], token: '[ID_2]' };
  sanitized = 'one [ID_2] one';
  expect((await revert()).sanitized_text).toBe(sanitized);
  tokens.push({ token: '[ID_1]', original_value: 'one', entity_type: 'ID', start: 8, end: 11, score: 1 });
  sanitized = 'one [ID_2] [ID_1]';
  await expect(revert()).rejects.toThrow();
  tokens.pop();
  tokens[0] = { ...tokens[0], token: '[ID_1]' };
  tokens.push({ token: '[ID_2]', original_value: 'one', entity_type: 'ID', start: 8, end: 11, score: 1 });
  sanitized = 'one [ID_1] [ID_2]';
  await expect(revert()).rejects.toThrow();
});
