import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { apiService } from '../src/services/api';
import { highlightTokens } from '../src/utils/textHighlighter';

const requests: unknown[] = [];
let tokens: object[];
let sanitized = '';
const server = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  requests.push(JSON.parse(body));
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify({ tokens, token_map_id: '00000000-0000-4000-8000-000000000001', sanitized_text: sanitized, processing_time_ms: 1 }));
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
    const reverted = await apiService.revertToken('map', '[OTHER_1]', text);
    expect(reverted.tokens[1]).toMatchObject({ start, end });
  });

  test(`manual selection of second ${value} uses code points on the wire`, async () => {
    tokens = spans;
    sanitized = text.replaceAll(value, '[ID_1]');
    const result = await apiService.manualTokenize('map', value, 'ID', start, end, text);
    expect(requests).toEqual([{
      token_map_id: 'map', text_to_tokenize: value, entity_type: 'ID',
      start: spans[1].start, end: spans[1].end,
    }]);
    expect(result.tokens[1]).toMatchObject({ start, end });
  });
}

test('reject invalid selections before sending anything', async () => {
  tokens = [];
  const text = '🙂AB';
  for (const [start, end] of [[0, 1], [1, 2], [-1, 2], [2, 5], [2, 2], [3, 2], [2.5, 4]]) {
    await expect(apiService.manualTokenize('map', text.slice(start, end), 'ID', start, end, text)).rejects.toThrow();
  }
  await expect(apiService.manualTokenize('map', 'B', 'ID', 2, 3, text)).rejects.toThrow();
  expect(requests).toEqual([]);
});

test('reject malformed or mismatched response spans', async () => {
  for (const [start, end] of [[-1, 2], [1, 4], [2, 1], [1, 1], [1.5, 2], [2, 3]]) {
    tokens = [{ start, end, original_value: 'A' }];
    await expect(apiService.sanitize('🙂AB')).rejects.toThrow();
  }
});
