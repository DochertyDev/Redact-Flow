import { apiService, recoveryMessage, SessionExpired } from '../services/api';
import { create } from 'zustand';
import { AppState, PreparedExport, Document, SanitizeResponse, PopupState } from '../types/index.ts';

type Span = { start: number; end: number };

// Carry forward only exposed parts of previously masked occurrences. A new
// manual mask can cover part of a reverted match, or several matches at once.
function exposedAfterEdit(previous: Span[], masks: Span[]) {
  const exposed: Span[] = [];
  let index = 0;
  for (const { start, end } of previous.sort((a, b) => a.start - b.start)) {
    let cursor = start;
    while (index < masks.length && masks[index].end <= start) index++;
    for (let i = index; i < masks.length && masks[i].start < end; i++) {
      if (masks[i].start > cursor) exposed.push({ start: cursor, end: masks[i].start });
      cursor = masks[i].end;
    }
    if (cursor < end) exposed.push({ start: cursor, end });
  }
  return exposed;
}

type SessionClock = { wall: number; monotonic: number; revision: number };

export function remaining(clock: SessionClock) {
  return Math.min(clock.wall - Date.now(), clock.monotonic - performance.now());
}

interface AppStore extends AppState {
  clock: SessionClock | null;
  unavailable: boolean;
  restoredFrom: string;
  exposed: Span[];
  decisions: { mask: boolean; keep: boolean };
  decide: (choice: 'mask' | 'keep', value: boolean) => void;
  approved: PreparedExport | null;
  approve: (snapshot: PreparedExport | null) => void;
  cleanupWarning: boolean;
  dismissCleanupWarning: () => void;
  forgetExport: (namespace: string) => void;
  publishExport: (snapshot: PreparedExport) => void;
  issued: ReadonlyMap<string, string>;
  setCurrentDocument: (doc: Document | null) => void;
  completeReview: (response: SanitizeResponse) => void;
  failReview: (message: string) => void;
  setLlmOutput: (output: string) => void;
  setDetokenizedText: (text: string, namespace?: string) => void;
  activeCopy: symbol | null;
  copyText: (text: string, onSuccess: () => void, onFailure?: () => void) => Promise<void>;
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
const undecided = { mask: false, keep: false };
const initialState = {
  exposed: [],
  decisions: undecided,
  approved: null,
  ...idle,
  currentDocument: null,
  revision: 0,
  clock: null, unavailable: false, restoredFrom: '',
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

export function canAdvance(state: AppStore) {
  if (state.unavailable || state.isLoading || state.revertingToken || state.popupState) return false;
  switch (state.currentStep) {
    case 1: return !!state.currentDocument;
    case 2: return !!state.exports.length && !!state.sanitizedText && !!state.tokenMapId;
    case 3: return !!state.detokenizedText;
    default: return false;
  }
}

export const useAppStore = create<AppStore>((set, get) => ({
  ...initialState,
  decide: (choice, value) => set(state => ({
    decisions: { ...state.decisions, [choice]: value },
    prepared: null, approved: null, successMessage: null,
  })),
  approve: snapshot => {
    const state = get();
    if ((!snapshot || snapshot === state.prepared) && !state.isLoading && !state.popupState && !state.activeCopy) {
      set({ approved: snapshot, successMessage: null });
    }
  },
  // A failed deletion concerns the backend, independent of the active document.
  cleanupWarning: false,
  dismissCleanupWarning: () => set({ cleanupWarning: false }),
  setCurrentDocument: (doc) => set({ ...initialState, currentDocument: doc }),
  forgetExport: namespace => set(state => ({
    exports: state.exports.filter(item => item.namespace !== namespace),
    ...(state.prepared?.namespace === namespace && { prepared: null, approved: null }),
  })),
  publishExport: (prepared) => set(state => {
    const { namespace, revision, retained } = prepared;
    if (state.revision !== revision || state.exports.some(item => item.namespace === namespace)) {
      throw new Error('Unexpected export.');
    }
    const known = state.exports.filter(item => retained.includes(item.namespace));
    return { prepared: Object.freeze(prepared), approved: null, exports: [...known, { namespace, revision }] };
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
      clock: null, isLoading: true,
      issued,
      exposed: exposedAfterEdit([...state.exposed, ...state.tokens], response.tokens),
      decisions: undecided,
      approved: null,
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
  setLlmOutput: (output) => set({ ...idle, llmOutput: output, detokenizedText: '', restoredFrom: '', error: null }),
  setDetokenizedText: (text, restoredFrom = '') => set({ detokenizedText: text, restoredFrom }),
  // Clipboard writes do not lock navigation. Only the latest copy in this
  // view owns feedback, independent of cleanup notices from older sessions.
  copyText: async (text, onSuccess, onFailure) => {
    const activeCopy = Symbol();
    set({ activeCopy, error: null, successMessage: null });
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (get().activeCopy === activeCopy && !expireIfDue()) {
        set({ activeCopy: null, error: onFailure ? null : 'Failed to copy text to clipboard.' });
        onFailure?.();
      }
      return;
    }
    if (get().activeCopy === activeCopy && !expireIfDue()) {
      set({ activeCopy: null });
      onSuccess();
    }
  },
  // Replacement inputs and resets revoke ownership, including late finally blocks.
  beginRequest: (revertingToken = null) => {
    const activeRequest = Symbol();
    pendingCheck = null;
    const current = () => get().activeRequest === activeRequest && !expireIfDue();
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
    const { currentStep, activeCopy } = get();
    if (currentStep === 3 && activeCopy) return;
    if (canAdvance(get())) {
      set({ activeCopy: null, error: null, successMessage: null, detokenizedText: '', restoredFrom: '', currentStep: currentStep + 1, popupState: null, selectionRange: null });
    }
  },
  goToPreviousStep: () => {
    const { currentStep } = get();
    if (get().isLoading || get().revertingToken) return;
    if (currentStep === 2) {
      set(initialState);
    } else if (currentStep > 2) {
      set({ activeCopy: null, successMessage: null, detokenizedText: '', restoredFrom: '', currentStep: currentStep - 1, error: null, popupState: null, selectionRange: null });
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
  if (previous.tokenMapId !== state.tokenMapId) {
    pendingCheck = null;
    void retireMap(previous.tokenMapId);
  }
  if (state.tokenMapId && state.revision !== previous.revision) void checkSession();
});

// Use both clocks so sleep and backwards wall-clock adjustments cannot grant
// extra time. Also check on completion, since timers can be throttled.
export function expireIfDue() {
  const { clock, failReview } = useAppStore.getState();
  if (!clock || remaining(clock) > 0) return false;
  failReview(recoveryMessage(new SessionExpired()));
  return true;
}

let pendingCheck: symbol | null = null;

// Scan/edit, idle refresh, and disclosure share one authoritative snapshot.
// A foreground request supersedes any background read, even on the same map.
export async function checkSession(namespace?: string) {
  const { tokenMapId, revision, activeRequest } = useAppStore.getState();
  if (!tokenMapId || expireIfDue()) return false;
  const check = Symbol();
  pendingCheck = check;
  const current = () => pendingCheck === check &&
    useAppStore.getState().activeRequest === activeRequest && !expireIfDue();
  const wall = Date.now(), monotonic = performance.now();
  let timer: number | undefined;
  try {
    // The desktop adapter does not implement Axios timeouts.
    const status = await Promise.race([
      apiService.sessionStatus(tokenMapId),
      new Promise<never>((_, reject) => { timer = window.setTimeout(reject, 5000); }),
    ]);
    if (!current()) return false;
    // Anchor the TTL at dispatch so a delayed response never adds time.
    const clock = {
      revision: status.revision,
      wall: wall + status.expires_in_ms,
      monotonic: monotonic + status.expires_in_ms,
    };
    if (remaining(clock) <= 0) throw new SessionExpired();
    const state = useAppStore.getState();
    if (status.revision < (state.clock?.revision ?? revision) ||
        Math.max(Date.now() - wall, performance.now() - monotonic) >= 5000) {
      throw new Error('Stale session status.');
    }
    const retained = (id: string) => status.retained.includes(id);
    const changed = status.revision !== revision;
    const lostPreview = state.prepared && !retained(state.prepared.namespace);
    const lostResult = state.restoredFrom && !retained(state.restoredFrom);
    const missing = namespace && !retained(namespace);
    useAppStore.setState({
      clock, unavailable: false, isLoading: !!activeRequest,
      exports: state.exports.filter(item => retained(item.namespace)),
      ...((changed || lostPreview) && { prepared: null, approved: null }),
      ...(lostResult && { detokenizedText: '', restoredFrom: '' }),
      ...(changed && { popupState: null, selectionRange: null, successMessage: null }),
      ...(state.unavailable && { error: null }),
      ...((lostPreview || lostResult || missing) && {
        successMessage: null, activeCopy: null,
        error: 'This export is no longer available. Check the remaining exports before continuing.',
      }),
    });
    return !missing;
  } catch (error) {
    if (!current()) return false;
    if (error instanceof SessionExpired) useAppStore.getState().failReview(recoveryMessage(error));
    else useAppStore.setState({
      ...idle, unavailable: true, prepared: null, approved: null, detokenizedText: '', restoredFrom: '',
      popupState: null, selectionRange: null, successMessage: null,
      error: 'Could not verify the session. Check the connection and retry before continuing.',
    });
    return false;
  } finally {
    window.clearTimeout(timer);
    if (pendingCheck === check) pendingCheck = null;
  }
}

export function refreshSession() {
  const state = useAppStore.getState();
  if (!pendingCheck && !state.isLoading && !state.unavailable) void checkSession();
}
