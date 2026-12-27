export interface Document {
  id: string;
  filename: string;
  text: string;
  mimeType: string;
}

export interface TokenInfo {
  token: string;
  originalValue: string;
  entityType: string;
  start: number;
  end: number;
  score: number;
}

export interface TokenUpdate {
  token: string;
  original_value: string;
  entity_type: string;
}

export interface PopupState {
  top: number;
  left: number;
  placement: 'above' | 'below';
  text: string;
  start: number;
  end: number;
}

export interface TokenMapping {
  token: string;
  originalValue: string;
  entityType: string;
  occurrenceIndex: number;
}

export interface ManualTokenRequest {
  token_map_id: string;
  text_to_tokenize: string;
  entity_type: string;
  start: number;
  end: number;
}

export interface BackendTokenInfo {
  token: string;
  original_value: string;
  entity_type: string;
  start: number;
  end: number;
  score: number;
}

export interface BackendSanitizeResponse {
  revision: number;
  sanitized_text: string;
  token_map_id: string;
  tokens: BackendTokenInfo[];
  processing_time_ms: number;
}

export type PresidioConfig = Record<string, unknown>;

// API Request/Response Types
export interface SanitizeRequest {
  text: string;
  presidio_config?: PresidioConfig; // Added
}

export interface SanitizeResponse {
  revision: number;
  sanitized_text: string;
  token_map_id: string;
  tokens: TokenInfo[];
  processing_time_ms: number; // Added
  additional_occurrences?: number; // Number of additional occurrences found during manual tokenization
}

export interface PreparedExport {
  revision: number;
  namespace: string;
  payload: string;
  limit: number;
  retained: string[];
}

export interface DetokenizeRequest {
  namespace: string;
  token_map_id: string;
  text: string;
}

export interface ReplyReport {
  altered: number;
  unknown: number;
  repairable: number;
  first_line: number;
  unused: number;
  missing_repeats: number;
}

export interface DetokenizeResponse {
  report: ReplyReport;
  replacements: number;
  detokenized_text: string;
}

export interface TokenUpdateRequest {
  token_map_id: string;
  updates: TokenUpdate[];
}

export interface ErrorResponse {
  code: string;
  message: string;
  details?: Record<string, unknown> | null;
}

export type AppState = {
  currentDocument: Document | null;
  revision: number;
  prepared: PreparedExport | null;
  exports: Pick<PreparedExport, 'namespace' | 'revision'>[];
  sanitizedText: string;
  tokenMapId: string;
  tokens: TokenInfo[];
  llmOutput: string;
  detokenizedText: string;
  currentStep: number;
  isLoading: boolean;
  error: string | null;
  successMessage: string | null;
  popupState: PopupState | null;
  selectionRange: { start: number; end: number } | null;
  revertingToken: string | null;
}
