import { create } from 'zustand';
import { AppState, Document, SanitizeResponse, PopupState } from '../types/index.ts';

interface AppStore extends AppState {
  setCurrentDocument: (doc: Document | null) => void;
  completeReview: (response: SanitizeResponse) => void;
  failReview: (message: string) => void;
  setLlmOutput: (output: string) => void;
  setDetokenizedText: (text: string) => void;
  activeRequest: symbol | null;
  beginRequest: (revertingToken?: string | null) => { current: () => boolean; finish: () => void };
  setError: (error: string | null) => void;
  setSuccessMessage: (message: string | null) => void;
  resetState: () => void;
  // New state and actions for the global popup
  popupState: PopupState | null;
  selectionRange: { start: number; end: number } | null;
  openPopup: (state: PopupState) => void;
  closePopup: () => void;
  setSelectionRange: (range: { start: number; end: number } | null) => void;
  goToNextStep: () => void;
  goToPreviousStep: () => void;
  // Token revert state
  revertingToken: string | null;
}

const idle = { activeRequest: null, isLoading: false, revertingToken: null };
const initialState = {
  ...idle,
  currentDocument: null,
  sanitizedText: '',
  tokenMapId: '',
  tokens: [],
  llmOutput: '',
  detokenizedText: '',
  currentStep: 1,
  error: null,
  successMessage: null,
  popupState: null, // Initial state for popup
  selectionRange: null, // Initial state for selection highlight
};

export function canAdvance(state: AppState) {
  if (state.isLoading || state.revertingToken || state.popupState) return false;
  switch (state.currentStep) {
    case 1: return !!state.currentDocument;
    case 2: return !!state.sanitizedText && !!state.tokenMapId;
    case 3: return !!state.detokenizedText;
    default: return false;
  }
}

export const useAppStore = create<AppStore>((set, get) => ({
  ...initialState,
  setCurrentDocument: (doc) => set({ ...initialState, currentDocument: doc }),
  completeReview: (response) => set({
    ...idle,
    sanitizedText: response.sanitized_text,
    tokenMapId: response.token_map_id,
    tokens: response.tokens,
    llmOutput: '',
    detokenizedText: '',
    error: null,
  }),
  failReview: (error) => set({
    ...initialState, currentDocument: get().currentDocument, currentStep: 2, error,
  }),
  setLlmOutput: (output) => set({ ...idle, llmOutput: output, detokenizedText: '', error: null }),
  setDetokenizedText: (text) => set({ detokenizedText: text }),
  // Replacement inputs and resets revoke ownership, including late finally blocks.
  beginRequest: (revertingToken = null) => {
    const activeRequest = Symbol();
    const current = () => get().activeRequest === activeRequest;
    set({ activeRequest, isLoading: true, revertingToken, error: null, successMessage: null });
    return {
      current,
      finish: () => { if (current()) set(idle); },
    };
  },
  setError: (error) => set({ error: error }),
  setSuccessMessage: (message) => set({ successMessage: message }),
  resetState: () => set(initialState),
  // Popup actions
  openPopup: (state) => set({ popupState: state }),
  closePopup: () => set({ popupState: null, selectionRange: null }),
  setSelectionRange: (range) => set({ selectionRange: range }),
  goToNextStep: () => {
    const { currentStep } = get();
    if (canAdvance(get())) {
      set({ currentStep: currentStep + 1, popupState: null, selectionRange: null });
    }
  },
  goToPreviousStep: () => {
    const { currentStep } = get();
    if (get().isLoading || get().revertingToken) return;
    if (currentStep === 2) {
      set(initialState);
    } else if (currentStep > 2) {
      set({ currentStep: currentStep - 1, error: null, popupState: null, selectionRange: null });
    }
  },
}));
