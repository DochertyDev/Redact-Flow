import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useAppStore } from '../../store/useAppStore';
import { apiService, recoveryMessage } from '../../services/api';

export const ManualTokenizationPopup: React.FC = () => {
  const {
    currentDocument,
    popupState,
    closePopup,
    tokenMapId,
    completeReview,
    failReview,
    beginRequest,
    tokens,
    setSuccessMessage,
    isLoading,
  } = useAppStore();

  const [manualEntityType, setManualEntityType] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const popupRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (popupState) {
      const dialog = popupRef.current;
      dialog?.showModal();
      setManualEntityType(''); // Reset input on new popup
      setLocalError(null);
      return () => dialog?.close();
    }
  }, [popupState]);

  // Validation function to check if form can be submitted
  const isFormValid = useCallback(() => {
    return popupState && manualEntityType.trim() !== '' && tokenMapId;
  }, [popupState, manualEntityType, tokenMapId]);

  const handleManualTokenize = async () => {
    if (isLoading) return;
    if (!currentDocument || !isFormValid()) {
      setLocalError('Missing data for manual tokenization.');
      return;
    }

    const request = beginRequest();
    setLocalError(null);
    try {
      const response = await apiService.manualTokenize(
        tokenMapId,
        popupState!.text,
        manualEntityType,
        popupState!.start,
        popupState!.end,
        currentDocument.text,
        tokens
      );
      if (!request.current()) return;
      completeReview(response);
      setSuccessMessage('Redaction applied. Review the updated document.');
      closePopup();
    } catch (err: unknown) {
      if (request.current()) failReview(recoveryMessage(err) + ' Sanitize again and recheck manual edits.');
    } finally {
      request.finish();
    }
  };

  if (!popupState) return null;

  return (
    <dialog ref={popupRef} aria-labelledby="manual-title" className="review-dialog"
      onCancel={event => { event.preventDefault(); if (!isLoading) closePopup(); }}>
      <form onSubmit={event => { event.preventDefault(); void handleManualTokenize(); }}>
        <h2 id="manual-title">Hide selection</h2>
        <p className="review-range">{popupState.text}</p>
        <p>Other matching occurrences may also be hidden. Check the updated document.</p>
        {localError && <p role="alert">{localError}</p>}
        <label>Entity type
          <input type="text" placeholder="Entity Type (e.g., EMPLOYEE_ID)"
            value={manualEntityType} disabled={isLoading} autoComplete="off" spellCheck={false}
            onChange={event => setManualEntityType(event.target.value.toUpperCase())} />
        </label>
        <div>
          <button type="button" disabled={isLoading} onClick={closePopup}>Cancel</button>
          <button className="review-primary" disabled={!isFormValid() || isLoading}>
            {isLoading ? 'Applying…' : 'Hide text'}
          </button>
        </div>
      </form>
    </dialog>
  );
};
