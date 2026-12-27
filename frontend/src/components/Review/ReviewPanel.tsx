import { OutgoingReview } from './OutgoingReview';
import { TokenHighlight } from '../Sanitize/TokenHighlight';
import { TokenSidebar } from './TokenSidebar';
import { Toast } from '../common/Toast';
import React, { useState, useRef, useMemo } from 'react';
import { retireMap, useAppStore } from '../../store/useAppStore';
import { Card } from '../common/Card';
import { Button } from '../common/Button';
import { highlightTokens } from '../../utils/textHighlighter';
import { apiService, InvalidScan, SessionExpired, recoveryMessage } from '../../services/api';
import { TokenInfo } from '../../types';
import { Maximize, BrushCleaning } from 'lucide-react';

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
    closePopup,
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

  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [enlargedPanel, setEnlargedPanel] = useState<'original' | 'sanitized' | null>(null);
  const originalTextRef = useRef<HTMLDivElement>(null);
  const sanitizedTextRef = useRef<HTMLDivElement>(null);
  const isScrollingRef = useRef(false);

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
    return highlightTokens(sanitizedText, occurrences);
  }, [sanitizedText, tokens]);

  const handleTextSelection = () => {
    if (!originalTextRef.current || !currentDocument || !canExport) return;

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.toString().trim() === '') {
      closePopup();
      return;
    }

    const range = selection.getRangeAt(0);
    if (!originalTextRef.current.contains(range.commonAncestorContainer)) return;
    const rect = range.getBoundingClientRect();

    const preSelectionRange = range.cloneRange();
    preSelectionRange.selectNodeContents(originalTextRef.current);
    preSelectionRange.setEnd(range.startContainer, range.startOffset);

    const start = preSelectionRange.toString().length;
    const end = start + range.toString().length;
    const text = range.toString();

    if (text.length > 0 && currentDocument.text.substring(start, end) === text) {
      const POPUP_HEIGHT = 120; // Estimated height
      const POPUP_WIDTH = 320; // w-80
      const BUFFER = 8;

      let top: number, left: number, placement: 'above' | 'below';

      if (window.innerHeight - rect.bottom >= POPUP_HEIGHT + BUFFER) {
        placement = 'below';
        top = rect.bottom + BUFFER;
      } else {
        placement = 'above';
        top = rect.top - POPUP_HEIGHT - BUFFER;
      }

      left = rect.left + (rect.width / 2) - POPUP_WIDTH / 2;

      if (left < BUFFER) left = BUFFER;
      if (left + POPUP_WIDTH > window.innerWidth - BUFFER) {
        left = window.innerWidth - POPUP_WIDTH - BUFFER;
      }

      openPopup({ top, left, placement, text, start, end });
      setSelectionRange({ start, end });
    } else {
      closePopup();
    }
  };

  const handleTokenClick = async (token: TokenInfo) => {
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

  const highlightedOriginalText = currentDocument ? highlightTokens(currentDocument.text, tokens, selectionRange) : [];

  // Synchronized scrolling handler
  const handleScroll = (source: 'original' | 'sanitized') => {
    if (isScrollingRef.current) {
      return;
    }

    isScrollingRef.current = true;

    const sourceRef = source === 'original' ? originalTextRef : sanitizedTextRef;
    const targetRef = source === 'original' ? sanitizedTextRef : originalTextRef;

    if (sourceRef.current && targetRef.current) {
      const sourceElement = sourceRef.current;
      const targetElement = targetRef.current;

      // Calculate scroll percentage
      const scrollPercentage = sourceElement.scrollTop / (sourceElement.scrollHeight - sourceElement.clientHeight);

      // Apply to target
      targetElement.scrollTop = scrollPercentage * (targetElement.scrollHeight - targetElement.clientHeight);
    }

    // Reset flag after a short delay to allow scroll event to complete
    setTimeout(() => {
      isScrollingRef.current = false;
    }, 50);
  };

  const expand = (panel: 'original' | 'sanitized') => (
    <Button variant="secondary" className="!p-2" aria-pressed={enlargedPanel === panel}
      aria-label={enlargedPanel === panel ? 'Show both documents' : 'Enlarge ' + panel}
      onClick={() => setEnlargedPanel(enlargedPanel === panel ? null : panel)}>
      <Maximize size={18} />
    </Button>
  );
  const panelStyle = 'glass-panel p-4 rounded-lg overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] leading-7';
  const height = enlargedPanel ? 'h-[65vh]' : 'h-[clamp(12rem,32vh,32rem)]';

  return (
    <div className="space-y-4">
      {successMessage && <Toast message={successMessage} onClose={() => setSuccessMessage(null)} />}
      <p className="text-center max-w-prose mx-auto">
        English detection can miss details. Review every line for identifying clues.
      </p>
      <div className="flex flex-col lg:flex-row gap-4">
        {enlargedPanel !== 'sanitized' && <Card className="flex-1 min-w-0 !p-4">
          <div className="flex flex-wrap justify-between items-center gap-2 mb-2">
            <h2 className="text-lg font-bold">Original Document</h2>
            {sanitizedText ? expand('original') :
              <Button onClick={handleSanitize} loading={isLoading} disabled={!currentDocument || isLoading}>
                <BrushCleaning size={18} className="mr-2" />Sanitize
              </Button>}
          </div>
          <p className="text-sm mb-3">Select missed text here after scanning.</p>
          <div ref={originalTextRef} tabIndex={0} aria-label="Original text"
            className={panelStyle + ' cursor-text ' + height}
            onMouseUp={handleTextSelection}
            onKeyUp={event => { if (event.key === 'Shift') handleTextSelection(); }}
            onScroll={() => handleScroll('original')}>
            {highlightedOriginalText.map((segment, index) => (
              <span key={index} className={segment.isSelection ? 'selection-highlight' : segment.isToken ? 'token-highlight' : ''}>
                {segment.text}
              </span>
            ))}
          </div>
        </Card>}
        {sanitizedText && enlargedPanel !== 'original' && <Card className="flex-1 min-w-0 !p-4">
          <div className="flex justify-between items-center gap-2 mb-2">
            <h2 className="text-lg font-bold">Sanitized Document</h2>
            {expand('sanitized')}
          </div>
          <p className="text-sm mb-3">Draft only. Select a token to reveal all its matches.</p>
          <div ref={sanitizedTextRef} tabIndex={0} aria-label="Masked draft"
            className={panelStyle + ' ' + height} onScroll={() => handleScroll('sanitized')}>
            {isLoading ? <span role="status">Updating redactions…</span> : highlightedSanitizedText.map((segment, index) => (
              <TokenHighlight key={index} segment={segment} onTokenClick={handleTokenClick} />
            ))}
          </div>
        </Card>}
        {sanitizedText && !isLoading && <TokenSidebar
          isOpen={isSidebarOpen}
          onToggle={() => setIsSidebarOpen(!isSidebarOpen)}
          tokens={tokens}
          onTokenClick={handleTokenClick}
          revertingToken={revertingToken}
          className={isSidebarOpen ? 'lg:w-80 !h-96' : 'lg:w-16'}
        />}
      </div>
      {sanitizedText && <OutgoingReview prepare={prepare} />}
    </div>
  );
};
