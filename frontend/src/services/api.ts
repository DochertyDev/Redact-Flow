import axios, { AxiosInstance, AxiosError } from 'axios';
import { PreparedExport, DetokenizeRequest, TokenUpdate, TokenUpdateRequest, PresidioConfig, BackendSanitizeResponse } from '../types';
import { ReplyReport, DetokenizeResponse, ErrorResponse, SanitizeResponse, TokenInfo } from '../types';

// All ranges are half-open on the unmodified original document. Python and
// the wire count Unicode code points. DOM ranges and JS slices count UTF-16 units.
function utf16Boundaries(text: string): number[] {
  const boundaries = [0];
  let offset = 0;
  for (const point of text) {
    offset += point.length;
    boundaries.push(offset);
  }
  return boundaries;
}

// Mirror exports.py's _CANDIDATE when independently rebuilding literal gaps.
// Pin Python 3.11 whitespace and Unicode 17.0 Nd zeroes independent of
// browser Unicode data. Only the bare-ID rule accepts non-ASCII digits.
const space = String.raw`[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]`;
const zeros = [
  0x30, 0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66,
  0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20, 0x1040,
  0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0,
  0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0,
  0xff10, 0x104a0, 0x10d30, 0x10d40, 0x11066, 0x110f0, 0x11136, 0x111d0, 0x112f0,
  0x11450, 0x114d0, 0x11650, 0x116c0, 0x116d0, 0x116da, 0x11730, 0x118e0, 0x11950,
  0x11bf0, 0x11c50, 0x11d50, 0x11da0, 0x11de0, 0x11f50, 0x16130, 0x16a60, 0x16ac0,
  0x16b50, 0x16d70, 0x1ccf0, 0x1d7ce, 0x1d7d8, 0x1d7e2, 0x1d7ec, 0x1d7f6, 0x1e140,
  0x1e2f0, 0x1e4f0, 0x1e5f1, 0x1e950, 0x1fbf0,
];
const decimal = '[' + zeros.map(z => String.fromCodePoint(z) + '-' + String.fromCodePoint(z + 9)).join('') + ']';
const separator = String.raw`(?:${space}*[:：_-]|${space}+(?=[a-fA-F0-9]{16}))`;
const literalCandidate = new RegExp([
  String.raw`[\[［{<]${space}*[Rr]${space}*[Ff]${separator}[^\[\]［］}>\r\n]*[\]］}>]?`,
  String.raw`\[[^\[\]\r\n]+_[0-9]+\]`,
  String.raw`[Rr][Ff]${separator}${space}*[a-fA-F0-9]{16,}`,
  String.raw`[a-fA-F0-9]{32}${space}*[:：_-]${space}*${decimal}+`,
].join('|'), 'gu');

const mapIdPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function toReviewResponse(
  data: BackendSanitizeResponse,
  text: string,
  boundaries = utf16Boundaries(text)
): SanitizeResponse {
  if (!Number.isSafeInteger(data.revision) || data.revision < 1 || typeof data.token_map_id !== 'string' || !mapIdPattern.test(data.token_map_id) ||
      !Number.isFinite(data.processing_time_ms) || !Array.isArray(data.tokens)) {
    throw new Error('Incomplete review response.');
  }

  // Verify every replacement and the untouched suffix, including zero findings.
  let cursor = 0;
  const parts: string[] = [];
  const bindings = new Map<string, string>();
  const identities = new Map<string, string>();
  const tokens = data.tokens.map(token => {
    const start = boundaries[token.start];
    const end = boundaries[token.end];
    if (!Number.isInteger(token.start) || !Number.isInteger(token.end) ||
        start === undefined || end === undefined || start >= end || start < cursor ||
        typeof token.token !== 'string' || !/^\[.+_\d+\]$/.test(token.token) ||
        typeof token.entity_type !== 'string' || !Number.isFinite(token.score) ||
        token.token === token.original_value || text.slice(start, end) !== token.original_value) {
      throw new Error('Invalid token range in response.');
    }
    if ((bindings.has(token.token) && bindings.get(token.token) !== token.original_value) ||
        (identities.has(token.original_value) && identities.get(token.original_value) !== token.token)) {
      throw new Error('Inconsistent token identity.');
    }
    bindings.set(token.token, token.original_value);
    identities.set(token.original_value, token.token);
    parts.push(text.slice(cursor, start), token.token);
    cursor = end;
    return {
      token: token.token,
      originalValue: token.original_value,
      entityType: token.entity_type,
      start,
      end,
      score: token.score,
    };
  });
  parts.push(text.slice(cursor));
  if (parts.join('') !== data.sanitized_text) {
    throw new Error('Inconsistent review response.');
  }
  return {
    revision: data.revision,
    sanitized_text: data.sanitized_text,
    token_map_id: data.token_map_id,
    tokens,
    processing_time_ms: data.processing_time_ms,
  };
}

// Retained occurrences must keep both their original span and their identity.
function validateEdit(
  result: SanitizeResponse,
  mapId: string,
  previous: TokenInfo[],
  edit: { remove: string } | { start: number; end: number; value: string; type: string }
) {
  const invalid = new Error('Unexpected review changes.');
  if (result.token_map_id !== mapId) throw invalid;
  const remaining = new Map(previous.map(token => [token.start, token]));
  if ('remove' in edit) {
    for (const token of previous) {
      if (token.token === edit.remove) remaining.delete(token.start);
    }
    if (remaining.size === previous.length) throw invalid;
  } else if (remaining.has(edit.start)) {
    throw invalid;
  }

  let selected = false;
  for (const token of result.tokens) {
    const prior = remaining.get(token.start);
    if (prior) {
      if (token.token !== prior.token || token.end !== prior.end || token.entityType !== prior.entityType ||
          token.originalValue !== prior.originalValue) throw invalid;
      remaining.delete(token.start);
    } else {
      // Manual edits may also mask other exact occurrences of the selection.
      if ('remove' in edit || token.originalValue !== edit.value || token.entityType !== edit.type) {
        throw invalid;
      }
      if (token.start === edit.start && token.end === edit.end) selected = true;
    }
  }
  if (remaining.size || (!('remove' in edit) && !selected)) throw invalid;
  return result;
}

export class InvalidScan extends Error {
  readonly mapId: string;
  constructor(id: string) {
    super('Invalid scan response.');
    this.mapId = id;
  }
}

export class SessionExpired extends Error {}
export class ExportUnavailable extends Error {}
class RequestFailure extends Error {}

function validReport(value: unknown): value is ReplyReport {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  return ['altered', 'unknown', 'repairable', 'first_line', 'unused', 'missing_repeats']
    .every(key => typeof data[key] === 'number' && Number.isSafeInteger(data[key]) && data[key] >= 0);
}

export class ReplyMismatch extends Error {
  report: ReplyReport;
  constructor(report: ReplyReport) {
    super();
    this.report = report;
  }
}

export function recoveryMessage(error: unknown) {
  if (error instanceof SessionExpired) {
    return 'The session expired or is unavailable. Sanitize the original again and review all redactions. The old reply cannot be restored with a new map.';
  }
  if (error instanceof RequestFailure) return error.message;
  return 'Processing failed. Check the input and try again.';
}

function validNamespaces(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id));
}

const commands = {
  '/health': 'health', '/sanitize': 'scan', '/session/status': 'status',
  '/tokens/manual': 'manual', '/tokens/revert': 'revert', '/tokens/update': 'confirm',
  '/exports': 'prepare', '/exports/retained': 'retained', '/detokenize': 'restore',
} as const;
type Command = typeof commands[keyof typeof commands] | 'discard';
type Bridge = Record<Command, (body: string) => Promise<{status: number; data: unknown} | null>> & {
  cancel: () => Promise<null>;
  onLoss: (listener: () => void) => () => void;
};
declare global {
  interface Window { electron?: Bridge }
}

class ApiService {
  private api: AxiosInstance;

  constructor() {
    this.api = axios.create({
      timeout: 90000, // 90 seconds timeout
      headers: {
        'Content-Type': 'application/json',
      },
    });
    if (typeof window !== 'undefined' && (window.location.protocol === 'file:' || window.electron)) {
      // Preserve the same response checks and domain errors in both clients.
      // file: is always desktop, including if preload fails to initialize.
      this.api.defaults.adapter = async config => {
        const path = config.url ?? '';
        const id = path.slice('/tokens/'.length);
        const discard = config.method === 'delete' && path.startsWith('/tokens/') && mapIdPattern.test(id);
        if (!discard && !Object.hasOwn(commands, path)) throw new Error('Unavailable');
        const op: Command = discard ? 'discard' : commands[path as keyof typeof commands];
        const body = discard ? JSON.stringify({ token_map_id: id }) : config.data ?? '{}';
        const result = await window.electron?.[op](body);
        if (!result) throw new Error('Unavailable');
        const response = { ...result, config, headers: {}, statusText: '' };
        if (result.status !== 200) throw new AxiosError('Rejected', undefined, config, undefined, response);
        return response;
      };
    } else if (typeof window !== 'undefined') {
      this.api.defaults.baseURL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:8000/api';
    }
    this.api.interceptors.response.use(
      (response) => response,
      (error: AxiosError<ErrorResponse>) => {
        // Only use the server envelope to select local, fixed recovery text.
        const response = error.response;
        if (!response) {
          if (typeof window !== 'undefined' && (window.location.protocol === 'file:' || window.electron)) {
            throw new RequestFailure('Local processing stopped. Scan again to start a new session.');
          }
          throw new RequestFailure('Check that the backend is running and try again.');
        }
        const { code, message } = response.data ?? {};
        if (response.status === 404 && code === 'TOKEN_MAP_NOT_FOUND') {
          throw new SessionExpired();
        }
        if (code === 'EXPORT_TOO_LARGE') {
          throw new RequestFailure('This export exceeds the reply limit. Review a smaller section before sharing.');
        }
        if (response.status === 404 && code === 'EXPORT_UNAVAILABLE') {
          throw new ExportUnavailable();
        }
        if (code === 'INVALID_REPLY') {
          if (response.status === 409 && validReport(response.data.details)) {
            throw new ReplyMismatch(response.data.details);
          }
          throw new RequestFailure('Check the selected export and use a reply containing intact placeholders from that export only.');
        }
        if (code === 'INVALID_REQUEST' || response.status === 422) {
          throw new RequestFailure('The backend rejected the input. Check its format and length, then try again.');
        }
        if (code === 'SANITIZATION_ERROR' && message === 'Failed to sanitize text.') {
          throw new RequestFailure('Analysis failed. Your original is still here. Try again before sharing.');
        }
        throw new RequestFailure('The backend could not complete the request. Try again.');
      }
    );
  }

  // Node-based contract tests supply their own loopback server.
  public setBaseURL(baseURL: string) {
    if (typeof window === 'undefined') this.api.defaults.baseURL = baseURL;
  }

  public async sanitize(text: string, config?: PresidioConfig): Promise<SanitizeResponse> {
    const response = await this.api.post<BackendSanitizeResponse>('/sanitize', { text, presidio_config: config });
    try {
      return toReviewResponse(response.data, text);
    } catch (error) {
      // Only a scan allocates a new map. Never delete an ID from an invalid edit.
      const id = response.data?.token_map_id;
      if (typeof id === 'string' && mapIdPattern.test(id)) throw new InvalidScan(id);
      throw error;
    }
  }

  public async sessionStatus(tokenMapId: string) {
    const { data } = await this.api.post('/session/status', { token_map_id: tokenMapId }, { timeout: 5000 });
    if (!Number.isSafeInteger(data?.revision) || data.revision < 1 ||
        !Number.isSafeInteger(data.expires_in_ms) || data.expires_in_ms < 0 || !validNamespaces(data.retained)) {
      throw new Error('Invalid session status.');
    }
    return data as { revision: number; expires_in_ms: number; retained: string[] };
  }

  public async retainedExports(tokenMapId: string): Promise<string[]> {
    const { data } = await this.api.post('/exports/retained', { token_map_id: tokenMapId }, { timeout: 5000 });
    if (!validNamespaces(data)) {
      throw new Error('Invalid retention response.');
    }
    return data;
  }

  public async prepare(tokenMapId: string, revision: number, text: string, tokens: TokenInfo[]) {
    const { data } = await this.api.post<PreparedExport>('/exports', { token_map_id: tokenMapId, revision });
    if (data.revision !== revision || typeof data.namespace !== 'string' ||
        !/^[a-f0-9]{32}$/.test(data.namespace) || !Number.isSafeInteger(data.limit) ||
        !validNamespaces(data.retained) || data.retained.length > data.limit || !data.retained.includes(data.namespace)) {
      throw new Error('Invalid export.');
    }
    // Verify the payload against the reviewed spans, including literal escapes.
    const ids = new Map<string, number>();
    function encode(value: string) {
      if (!ids.has(value)) ids.set(value, ids.size + 1);
      return '[RF:' + data.namespace + ':' + ids.get(value) + ']';
    }
    const gap = (value: string) => value.replace(literalCandidate, encode);
    let cursor = 0;
    const parts = [];
    for (const token of tokens) {
      parts.push(gap(text.slice(cursor, token.start)), encode(token.originalValue));
      cursor = token.end;
    }
    parts.push(gap(text.slice(cursor)));
    if (parts.join('') !== data.payload) throw new Error('Unexpected export content.');
    return data;
  }

  public async detokenize(tokenMapId: string, namespace: string, llm_output: string): Promise<DetokenizeResponse> {
    const requestBody: DetokenizeRequest = { token_map_id: tokenMapId, namespace, text: llm_output };
    const response = await this.api.post<DetokenizeResponse>('/detokenize', requestBody);
    if (!validReport(response.data.report) || response.data.report.altered || response.data.report.unknown ||
        !Number.isSafeInteger(response.data.replacements) || response.data.replacements < 0 ||
        typeof response.data.detokenized_text !== 'string' || !response.data.detokenized_text) {
      throw new Error('Incomplete restoration response.');
    }
    return response.data;
  }

  public async updateTokens(tokenMapId: string, updates: TokenUpdate[]): Promise<void> {
    const requestBody: TokenUpdateRequest = { token_map_id: tokenMapId, updates };
    await this.api.post<void>('/tokens/update', requestBody);
  }

  public async deleteTokenMap(tokenMapId: string): Promise<void> {
    await this.api.delete<void>(`/tokens/${tokenMapId}`);
  }

  public async checkHealth(): Promise<{ status: string }> {
    const response = await this.api.get<{ status: string }>('/health');
    return response.data;
  }

  public async manualTokenize(
    tokenMapId: string,
    textToTokenize: string,
    entityType: string,
    start: number,
    end: number,
    originalText: string,
    previous: TokenInfo[]
  ): Promise<SanitizeResponse> {
    const boundaries = utf16Boundaries(originalText);
    // A UTF-16 index inside a surrogate pair has no code point boundary.
    const pointStart = boundaries.indexOf(start);
    const pointEnd = boundaries.indexOf(end);
    if (pointStart < 0 || pointEnd <= pointStart || originalText.slice(start, end) !== textToTokenize) {
      throw new Error('Invalid text selection.');
    }
    const response = await this.api.post<BackendSanitizeResponse>('/tokens/manual', {
      token_map_id: tokenMapId,
      text_to_tokenize: textToTokenize,
      entity_type: entityType,
      start: pointStart,
      end: pointEnd,
    });
    return validateEdit(toReviewResponse(response.data, originalText, boundaries), tokenMapId, previous, {
      start, end, value: textToTokenize, type: entityType,
    });
  }

  public async revertToken(tokenMapId: string, token: string, originalText: string, previous: TokenInfo[]): Promise<SanitizeResponse> {
    const response = await this.api.post<BackendSanitizeResponse>('/tokens/revert', {
      token_map_id: tokenMapId,
      token: token,
    });
    return validateEdit(toReviewResponse(response.data, originalText), tokenMapId, previous, { remove: token });
  }
}

export const apiService = new ApiService();
