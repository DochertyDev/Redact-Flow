import { OutgoingReview } from './OutgoingReview';
import { TokenHighlight } from '../Sanitize/TokenHighlight';
import { TokenSidebar } from './TokenSidebar';
import { Toast } from '../common/Toast';
import React, { useState, useRef, useMemo } from 'react';
import { retireMap, useAppStore } from '../../store/useAppStore';
import './review.css';
import { highlightTokens } from '../../utils/textHighlighter';
import { apiService, InvalidScan, SessionExpired, recoveryMessage } from '../../services/api';
import { TokenInfo } from '../../types';
import { Eye, EyeOff, Highlighter, KeyRound, ScanText, UserRound } from 'lucide-react';

export const ReviewPanel: React.FC = () => {
  const {
    sanitizedText, revision, prepared, publishExport, retainExports, setError, exports,
    tokens,
    tokenMapId,
    currentDocument,
    selectionRange,
    activeCopy, decisions, exposed,
    completeReview,
    failReview,
    popupState,
    openPopup,
    setSelectionRange,
    isLoading,
    beginRequest,
    revertingToken,
    successMessage,
    setSuccessMessage,
  } = useAppStore();

  const canExport = !!sanitizedText && !!tokenMapId && !isLoading && !revertingToken && !popupState && !activeCopy;

  const handleSanitize = async () => {
    if (!currentDocument || isLoading || tokenMapId) {
      return;
    }

    const request = beginRequest();
    try {
      const response = await apiService.sanitize(currentDocument.text);
      if (request.current()) completeReview(response);
      else void retireMap(response.token_map_id);
    } catch (error) {
      if (error instanceof InvalidScan) void retireMap(error.mapId);
      if (request.current()) failReview(recoveryMessage(error));
    } finally {
      request.finish();
    }
  };

  const [selected, setSelected] = useState<TokenInfo | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [hint, setHint] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  React.useEffect(() => {
    // A retained outgoing preview owns focus when returning from Restore.
    if (!useAppStore.getState().prepared) title.current?.focus();
  }, []);
  const originalTextRef = useRef<HTMLDivElement>(null);
  const manualButton = useRef<HTMLButtonElement>(null);
  const selector = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDialogElement>(null);
  const exportReview = useRef<HTMLDivElement>(null);
  const selectedToken = selected && tokens.includes(selected) ? selected : null;
  const matches = selectedToken ? tokens.filter(t => t.token === selectedToken.token).length : 0;
  const source = currentDocument?.text ?? '';

  const wasOpen = useRef(false);
  React.useEffect(() => {
    if (wasOpen.current && !popupState) manualButton.current?.focus({ preventScroll: true });
    wasOpen.current = !!popupState;
  }, [popupState]);

  React.useEffect(() => {
    if (selecting) selector.current?.focus();
  }, [selecting]);

  // Project the validated original spans into the output in UTF-16 units.
  // Token-shaped source text between replacements is always plain text.
  const highlightedSanitizedText = useMemo(() => {
    let shift = 0;
    const occurrences = tokens.map(token => {
      const start = token.start + shift;
      const end = start + token.token.length;
      shift = end - token.end;
      return { ...token, start, end };
    });
    // A draft offset is not a source offset. Keep the original identity for jumps.
    const byStart = new Map(occurrences.map((occurrence, i) => [occurrence.start, tokens[i]]));
    return highlightTokens(sanitizedText, occurrences).map(segment =>
      segment.tokenInfo ? { ...segment, tokenInfo: byStart.get(segment.tokenInfo.start) } : segment
    );
  }, [sanitizedText, tokens]);

  function requestMark(start: number, end: number, text: string) {
    if (!canExport || !text.trim() || source.slice(start, end) !== text) return;
    if (tokens.some(t => start < t.end && end > t.start)) {
      setHint('That selection includes hidden text. Select an unmarked phrase.');
      return;
    }
    setHint('');
    setSelecting(false);
    setSelected(null);
    openPopup({ text, start, end });
    setSelectionRange({ start, end });
  }

  function handleTextSelection() {
    const root = originalTextRef.current;
    const selection = window.getSelection();
    if (!root || !selection?.rangeCount || selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return false;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(root);
    prefix.setEnd(range.startContainer, range.startOffset);
    const start = prefix.toString().length;
    requestMark(start, start + range.toString().length, range.toString());
    return true;
  }

  function cancelSelection() {
    setSelecting(false);
    setHint('');
    manualButton.current?.focus();
  }

  function markFromKeyboard() {
    const input = selector.current;
    if (!input || input.value !== source.replace(/\r\n?/g, '\n')) return;
    const { selectionStart, selectionEnd } = input;
    if (!input.value.slice(selectionStart, selectionEnd).trim()) {
      setHint('Select text first using Shift and the arrow keys or touch handles.');
      input.focus();
      return;
    }
    // Textareas normalize CRLF to LF. Map back to the unchanged source offsets.
    let start = selectionStart, end = selectionEnd;
    for (let i = source.indexOf('\r\n'); i !== -1 && i < end; i = source.indexOf('\r\n', i + 2)) {
      if (i < start) start++;
      end++;
    }
    requestMark(start, end, source.slice(start, end));
  }

  function choose(token: TokenInfo, jump = false) {
    setSelected(token);
    setHint('');
    if (jump) {
      const target = originalTextRef.current?.querySelector<HTMLElement>(`[data-start="${token.start}"]`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
    }
  }

  const keepVisible = async (token: TokenInfo) => {
    if (!currentDocument || !canExport) {
      return; // Prevent multiple simultaneous reverts
    }

    const request = beginRequest(token.token);

    try {
      const response = await apiService.revertToken(tokenMapId, token.token, currentDocument.text, tokens);
      
      if (request.current()) completeReview(response);
    } catch (error) {
      if (request.current()) failReview(recoveryMessage(error) + ' Sanitize again and recheck manual edits.');
    } finally {
      request.finish();
    }
  };

  const prepare = async () => {
    if ((tokens.length && !decisions.mask) || (exposed.length && !decisions.keep)) return;
    if (!currentDocument || !canExport) return;
    const request = beginRequest();
    try {
      const snapshot = await apiService.prepare(tokenMapId, revision, currentDocument.text, tokens);
      if (request.current()) publishExport(snapshot);
    } catch (error) {
      if (!request.current()) return;
      if (error instanceof SessionExpired) return failReview(recoveryMessage(error));
      // A lost response may still have consumed a retention slot. Never retry issuance.
      if (exports.length) {
        try {
          const retained = await apiService.retainedExports(tokenMapId);
          if (!request.current()) return;
          retainExports(retained);
          if (prepared && !retained.includes(prepared.namespace)) {
            return setError('Preparation could not be confirmed and the previous preview is no longer available. Prepare a new export before sharing.');
          }
        } catch (checkError) {
          if (!request.current()) return;
          if (checkError instanceof SessionExpired) return failReview(recoveryMessage(checkError));
          retainExports(null);
          return setError('Could not verify earlier exports. Prepare again before sharing. Earlier replies still require a live export.');
        }
      }
      setError(recoveryMessage(error));
    } finally {
      request.finish();
    }
  };

  const highlightedOriginalText = useMemo(
    () => highlightTokens(source, tokens, selectionRange), [source, tokens, selectionRange]
  );

  return (
    <>
      {successMessage && <Toast message={successMessage} onClose={() => setSuccessMessage(null)} />}
      <section className="review-page" aria-label="Document review">
        <div className="review-column">
          <div className="review-title">
            <h2 ref={title} tabIndex={-1}>{currentDocument?.filename === 'original_text.txt' ? 'Original text' : currentDocument?.filename}</h2>
            {!!sanitizedText && <button disabled={!canExport || selecting} aria-haspopup="dialog"
              onClick={() => list.current?.showModal()}><EyeOff size={16} />{tokens.length} hidden</button>}
          </div>
          <p className="review-hint" aria-live="polite">
            {isLoading ? 'Checking your document…' : hint || (selecting
              ? 'Select a phrase with touch handles or Shift + arrows, then choose Hide selection.'
              : 'English detection can miss details. Review the full text for identifying clues.')}
          </p>
          {selecting ? (
            /* Native readonly fields in Chromium ignore Shift + arrows. A controlled
               value allows caret movement without accepting any text changes. */
            <textarea ref={selector} aria-readonly="true" value={source} aria-label="Select missed text"
              inputMode="none" spellCheck={false} autoComplete="off" onChange={() => {}}
              onBeforeInput={event => event.preventDefault()} onPaste={event => event.preventDefault()}
              onDrop={event => event.preventDefault()}
              className="review-text" onKeyDown={event => {
                if (event.key === 'Escape') cancelSelection();
                if (event.key === 'Enter') markFromKeyboard();
              }} />
          ) : (
            <div ref={originalTextRef} tabIndex={0} role="region" aria-label="Original text"
              className="review-text" onMouseUp={handleTextSelection}
              onKeyUp={event => { if (event.key === 'Shift') handleTextSelection(); }}>
              {highlightedOriginalText.map((segment, index) => {
                const token = segment.tokenInfo;
                return token ? (
                  <span key={token.start} role="button" tabIndex={canExport ? 0 : -1}
                    className="review-mark" data-start={token.start}
                    aria-pressed={selectedToken === token} aria-disabled={!canExport}
                    onKeyDown={event => {
                      if (canExport && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault();
                        choose(token);
                      }
                    }}
                    onClick={() => { if (canExport && !window.getSelection()?.toString()) choose(token); }}>
                    {segment.text}
                  </span>
                ) : <span key={'plain-' + index} className={segment.isSelection ? 'review-range' : undefined}>{segment.text}</span>;
              })}
            </div>
          )}
        </div>
        <aside className="review-controls" aria-label="Review actions">
          <div className="review-bar">
            {isLoading && !sanitizedText && window.electron && <button onClick={() => {
              failReview('Scan cancelled. Your original is still here.');
              void window.electron?.cancel().catch(() => setError('Could not confirm cancellation. Close the app before continuing.'));
            }}>Cancel scan</button>}
            {!sanitizedText ? <button className="review-primary" onClick={handleSanitize} disabled={!currentDocument || isLoading}>
              <ScanText size={18} />{isLoading ? 'Scanning…' : 'Sanitize'}
            </button> : <>
              <div className="review-choice" aria-live="polite">
                {selectedToken ? <>
                  <UserRound size={20} />
                  <div><strong>{selectedToken.originalValue}</strong>
                    <small>{selectedToken.entityType.toLowerCase().replaceAll('_', ' ')} · {matches} hidden</small>
                  </div>
                </> : <span>{selecting ? 'Select missed text' : 'Select a highlight to review it'}</span>}
              </div>
              {selectedToken && <button className="review-keep" disabled={!canExport}
                onClick={() => keepVisible(selectedToken)}><Eye size={17} />
                {matches === 1 ? 'Keep visible' : `Keep all ${matches} visible`}</button>}
              {selecting && <button onClick={cancelSelection}>Cancel</button>}
              <button ref={manualButton} className="review-manual" disabled={!canExport}
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  if (selecting) return markFromKeyboard();
                  if (!handleTextSelection()) { setSelected(null); setHint(''); setSelecting(true); }
                }}><Highlighter size={17} />Hide selection</button>
              <button className="review-primary" disabled={!canExport || selecting}
                onClick={() => {
                  exportReview.current?.focus({ preventScroll: true });
                  exportReview.current?.scrollIntoView({ block: 'start' });
                }}><Eye size={17} />Review export</button>
            </>}
          </div>
          <p><KeyRound size={15} />Restoring a reply requires a live session.</p>
        </aside>
      </section>
      {sanitizedText && <>
        <TokenSidebar dialog={list} tokens={tokens} onSelect={token => choose(token, true)} />
        <div ref={exportReview} tabIndex={-1} className="review-export">
          <h2>Masked draft</h2>
          <p className="review-hint">Review these replacements before preparing the exact outgoing text.</p>
          <div className="review-draft" role="region" tabIndex={0} aria-label="Masked draft">
            {isLoading ? 'Updating…' : highlightedSanitizedText.map((segment, index) => (
              <TokenHighlight key={index} segment={segment} disabled={!canExport || selecting}
                onTokenClick={token => choose(token, true)} />
            ))}
          </div>
          <OutgoingReview prepare={prepare} />
        </div>
      </>}
    </>
  );
};
