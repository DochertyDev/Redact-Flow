import { apiService, SessionExpired } from '../services/api';
import { create } from 'zustand';
import { AppState, PreparedExport, Document, SanitizeResponse, PopupState } from '../types/index.ts';

interface AppStore extends AppState {
  cleanupWarning: boolean;
  dismissCleanupWarning: () => void;
  retainExports: (namespaces: string[] | null) => void;
  publishExport: (snapshot: PreparedExport) => void;
  issued: ReadonlyMap<string, string>;
  setCurrentDocument: (doc: Document | null) => void;
  completeReview: (response: SanitizeResponse) => void;
  failReview: (message: string) => void;
  setLlmOutput: (output: string) => void;
  setDetokenizedText: (text: string) => void;
  activeCopy: symbol | null;
  copyText: (text: string, onSuccess: () => void) => Promise<void>;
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

const idle = { activeCopy: null, activeRequest: null, isLoading: false, revertingToken: null };
const initialState = {
  ...idle,
  currentDocument: null,
  revision: 0,
  exports: [],
  prepared: null,
  sanitizedText: '',
  tokenMapId: '',
  issued: new Map<string, string>(),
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
    case 2: return !!state.exports.length && !!state.sanitizedText && !!state.tokenMapId;
    case 3: return !!state.detokenizedText;
    default: return false;
  }
}

export const useAppStore = create<AppStore>((set, get) => ({
  ...initialState,
  // A failed deletion concerns the backend, independent of the active document.
  cleanupWarning: false,
  dismissCleanupWarning: () => set({ cleanupWarning: false }),
  setCurrentDocument: (doc) => set({ ...initialState, currentDocument: doc }),
  // Never import unseen preparations. If the check also failed, keep known
  // choices for explicit restore attempts but withdraw the unverified preview.
  retainExports: (namespaces) => set(state => ({
    exports: namespaces ? state.exports.filter(item => namespaces.includes(item.namespace)) : state.exports,
    prepared: state.prepared && namespaces?.includes(state.prepared.namespace) ? state.prepared : null,
  })),
  publishExport: (prepared) => set(state => {
    const { namespace, revision, retained } = prepared;
    if (state.revision !== revision || state.exports.some(item => item.namespace === namespace)) {
      throw new Error('Unexpected export.');
    }
    const known = state.exports.filter(item => retained.includes(item.namespace));
    return { prepared, exports: [...known, { namespace, revision }] };
  }),
  completeReview: (response) => set(state => {
    if (response.revision !== state.revision + 1) throw new Error('Unexpected revision.');
    // Retired bindings remain valid for older replies. Check both directions
    // before publishing a review and discard history on session reset.
    const issued = new Map(state.issued);
    const byValue = new Map<string, string>();
    for (const [token, value] of issued) byValue.set(value, token);
    for (const { token, originalValue } of response.tokens) {
      if ((issued.has(token) && issued.get(token) !== originalValue) ||
          (byValue.has(originalValue) && byValue.get(originalValue) !== token)) {
        throw new Error('Inconsistent session binding.');
      }
      issued.set(token, originalValue);
      byValue.set(originalValue, token);
    }
    return {
      ...idle,
      issued,
      revision: response.revision,
      prepared: null,
      sanitizedText: response.sanitized_text,
      tokenMapId: response.token_map_id,
      tokens: response.tokens,
      llmOutput: '',
      detokenizedText: '',
      error: null,
    };
  }),
  failReview: (error) => set({
    ...initialState, currentDocument: get().currentDocument, currentStep: 2, error,
  }),
  setLlmOutput: (output) => set({ ...idle, llmOutput: output, detokenizedText: '', error: null }),
  setDetokenizedText: (text) => set({ detokenizedText: text }),
  // Clipboard writes do not lock navigation. Only the latest copy in this
  // view owns feedback, independent of cleanup notices from older sessions.
  copyText: async (text, onSuccess) => {
    const activeCopy = Symbol();
    set({ activeCopy });
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (get().activeCopy === activeCopy) {
        set({ activeCopy: null, error: 'Failed to copy text to clipboard.' });
      }
      return;
    }
    if (get().activeCopy === activeCopy) {
      set({ activeCopy: null });
      onSuccess();
    }
  },
  // Replacement inputs and resets revoke ownership, including late finally blocks.
  beginRequest: (revertingToken = null) => {
    const activeRequest = Symbol();
    const current = () => get().activeRequest === activeRequest;
    set({ activeCopy: null, activeRequest, isLoading: true, revertingToken, error: null, successMessage: null });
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
      set({ activeCopy: null, currentStep: currentStep + 1, popupState: null, selectionRange: null });
    }
  },
  goToPreviousStep: () => {
    const { currentStep } = get();
    if (get().isLoading || get().revertingToken) return;
    if (currentStep === 2) {
      set(initialState);
    } else if (currentStep > 2) {
      set({ activeCopy: null, detokenizedText: '', currentStep: currentStep - 1, error: null, popupState: null, selectionRange: null });
    }
  },
}));

// Observe ownership changes after the synchronous reset. Edits keep their map.
// A late scan can also allocate a map that never entered the store.
export async function retireMap(id: string) {
  if (!id || id.toLowerCase() === useAppStore.getState().tokenMapId.toLowerCase()) return;
  try {
    await apiService.deleteTokenMap(id);
  } catch (error) {
    if (!(error instanceof SessionExpired)) useAppStore.setState({ cleanupWarning: true });
  }
}

useAppStore.subscribe((state, previous) => {
  if (previous.tokenMapId !== state.tokenMapId) void retireMap(previous.tokenMapId);
});
