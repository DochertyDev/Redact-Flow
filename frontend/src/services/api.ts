import axios, { AxiosInstance, AxiosError } from 'axios';
import { DetokenizeRequest, TokenUpdate, TokenUpdateRequest, PresidioConfig, BackendSanitizeResponse } from '../types';
import { DetokenizeResponse, SanitizeResponse } from '../types';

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

function toReviewResponse(
  data: BackendSanitizeResponse,
  text: string,
  boundaries = utf16Boundaries(text)
): SanitizeResponse {
  const tokens = data.tokens.map(token => {
    const start = boundaries[token.start];
    const end = boundaries[token.end];
    if (!Number.isInteger(token.start) || !Number.isInteger(token.end) ||
        start === undefined || end === undefined || start >= end ||
        text.slice(start, end) !== token.original_value) {
      throw new Error('Invalid token range in response.');
    }
    return {
      token: token.token,
      originalValue: token.original_value,
      entityType: token.entity_type,
      start,
      end,
      score: token.score,
    };
  });
  return {
    sanitized_text: data.sanitized_text,
    token_map_id: data.token_map_id,
    tokens,
    processing_time_ms: data.processing_time_ms,
  };
}

class ApiService {
  private api: AxiosInstance;

  constructor() {
    this.api = axios.create({
      baseURL: '', // This will be set dynamically by the App component
      timeout: 90000, // 90 seconds timeout
      headers: {
        'Content-Type': 'application/json',
      },
    });
    this.api.interceptors.response.use(
      (response) => response,
      (error: AxiosError) => {
        if (error.response) {
          // Never propagate response bodies or Axios errors containing request data.
          return Promise.reject(new Error('An API error occurred.'));
        } else if (error.request) {
          // The request was made but no response was received
          return Promise.reject(new Error('Network Error: Please check your internet connection.'));
        } else {
          // Something happened in setting up the request that triggered an Error
          return Promise.reject(new Error('Request Error: Could not send request.'));
        }
      }
    );
  }

  public setBaseURL(baseURL: string) {
    this.api.defaults.baseURL = baseURL;
  }

  public async sanitize(text: string, config?: PresidioConfig): Promise<SanitizeResponse> {
    const response = await this.api.post<BackendSanitizeResponse>('/sanitize', { text, presidio_config: config });
    return toReviewResponse(response.data, text);
  }

  public async detokenize(tokenMapId: string, llm_output: string): Promise<DetokenizeResponse> {
    const requestBody: DetokenizeRequest = { token_map_id: tokenMapId, text: llm_output };
    const response = await this.api.post<DetokenizeResponse>('/detokenize', requestBody);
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
    originalText: string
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
    return toReviewResponse(response.data, originalText, boundaries);
  }

  public async revertToken(tokenMapId: string, token: string, originalText: string): Promise<SanitizeResponse> {
    const response = await this.api.post<BackendSanitizeResponse>('/tokens/revert', {
      token_map_id: tokenMapId,
      token: token,
    });
    return toReviewResponse(response.data, originalText);
  }
}

export const apiService = new ApiService();
