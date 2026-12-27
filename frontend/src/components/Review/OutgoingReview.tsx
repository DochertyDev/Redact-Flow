import { useEffect, useRef } from 'react';
import { Copy, Download, ArrowRight } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { apiService, recoveryMessage, SessionExpired } from '../../services/api';
import { downloadTextFile } from '../../utils/fileReader';
import { Button } from '../common/Button';

const instruction = 'Preserve every [RF:…] placeholder exactly as written, including brackets, case, punctuation and all repeated occurrences. Do not invent, renumber or expand placeholders.'

export function OutgoingReview({ prepare }: { prepare: () => void }) {
  const {
    tokens, currentDocument, exposed, decisions, decide, prepared, approved, approve,
    beginRequest, tokenMapId, retainExports, failReview, activeCopy, copyText, isLoading, popupState, setSuccessMessage, setError, exports, goToNextStep,
  } = useAppStore();
  const preview = useRef<HTMLPreElement>(null);
  const busy = isLoading || !!popupState || !!activeCopy;
  const unresolved = (decisions.mask ? 0 : tokens.length) + (decisions.keep ? 0 : exposed.length);
  const ready = !busy && !unresolved && !!prepared && approved === prepared;

  useEffect(() => {
    if (prepared) preview.current?.focus();
  }, [prepared]);

  async function handoff(action: 'copy' | 'download') {
    if (!ready) return;
    const request = beginRequest();
    function ownsPreview() {
      const state = useAppStore.getState();
      return request.current() && state.currentStep === 2 && state.tokenMapId === tokenMapId &&
        state.approved === prepared && state.prepared === prepared && !state.popupState;
    }

    // Point-in-time check only. A session can still expire after the response.
    try {
      const retained = await apiService.retainedExports(tokenMapId);
      if (!ownsPreview()) return;
      retainExports(retained);
      if (!retained.includes(prepared.namespace)) {
        return setError('This export is no longer available. Prepare and approve a new export before sharing.');
      }
    } catch (error) {
      if (!ownsPreview()) return;
      if (error instanceof SessionExpired) return failReview(recoveryMessage(error));
      retainExports(null);
      return setError('Could not verify this export. Check the connection, then prepare and approve a new export.');
    } finally {
      // Release request ownership before copyText takes over clipboard feedback.
      request.finish();
    }

    if (navigator.userActivation && !navigator.userActivation.isActive) {
      return setError('The browser interaction timed out during verification. Try again.');
    }
    if (action === 'copy') {
      return copyText(prepared.payload, () => setSuccessMessage('Sanitized text copied to clipboard!'));
    }
    try {
      downloadTextFile(prepared.payload, 'sanitized.txt');
      setSuccessMessage('Download requested. Check your browser for completion.');
    } catch {
      setError('Could not start the download. Try again or copy the approved text.');
    }
  }

  return (
    <section aria-label="Export review" className="rounded-xl bg-white/90 text-sm [&_button]:!backdrop-filter-none [&_input]:accent-emerald-700">
      <div className="p-5 flex flex-wrap gap-4 items-center justify-between">
        <div className="min-w-0 space-y-2">
          <p aria-live="polite" className="font-semibold text-base">
            {tokens.length} masked · {unresolved} unresolved · {decisions.keep ? exposed.length : 0} kept visible
          </p>
          {!tokens.length && !exposed.length && <p>No matches found. The full text may leave unchanged.</p>}
          {!!tokens.length && <label className="flex items-center gap-2">
            <input type="checkbox" disabled={busy} checked={decisions.mask}
              onChange={event => decide('mask', event.target.checked)} />
            Mask all highlighted matches
          </label>}
          {!!exposed.length && <div className="bg-amber-50 text-amber-950 p-3 space-y-2 rounded-lg">
            <p>Reverted text is visible. Select it in the original to mask it again.</p>
            <ul className="max-h-32 overflow-auto list-disc pl-5 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {exposed.map(({ start, end }) => <li key={start}>{currentDocument?.text.slice(start, end)}</li>)}
            </ul>
            <label className="flex items-center gap-2 font-semibold">
              <input type="checkbox" disabled={busy} checked={decisions.keep}
                onChange={event => decide('keep', event.target.checked)} />
              Keep all listed text visible
            </label>
          </div>}
        </div>
        <div className="space-y-2 max-w-sm">
          <Button disabled={busy || !!unresolved} onClick={prepare}>
            {prepared ? 'Prepare another export' : 'Prepare export'}
          </Button>
          <p>Only the last 10 preparations are kept, even if a response is lost. Restoration requires a live session.</p>
        </div>
      </div>
      <div className="border-t border-emerald-200 p-5 grid lg:grid-cols-[1fr_22rem] gap-5">
        <div className="min-w-0">
          <h3 className="font-bold text-lg mb-2">Outgoing plain text</h3>
          {isLoading ? <p aria-live="polite">Checking export availability…</p> : prepared ? <>
            <pre ref={preview} tabIndex={0} aria-label="Outgoing text"
              className="scroll-mt-28 max-h-[60vh] overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] border-l-4 border-emerald-700 p-4 bg-emerald-50 font-sans text-base leading-7">{prepared.payload}</pre>
            <p className="mt-2 text-gray-600 break-all">sanitized.txt · Revision {prepared.revision} · {prepared.namespace}</p>
          </> : <p>Resolve any open decisions and prepare an export to see exactly what will leave.</p>}
        </div>
        <div className="space-y-3">
          <p>Repeated tokens link mentions. Clipboard history can sync copies. External services may retain shared text. Check the destination first.</p>
          <label className="flex gap-2 items-start font-semibold">
            <input className="mt-1" type="checkbox" disabled={busy || !prepared || !!unresolved}
              checked={!!prepared && prepared === approved} onChange={event => approve(event.target.checked ? prepared : null)} />
            I reviewed the full outgoing text and approve this export
          </label>
          <div className="flex flex-wrap gap-2">
            <Button aria-label="Copy Sanitized Text" disabled={!ready} onClick={() => void handoff('copy')}><Copy size={17} className="mr-2" />{activeCopy ? 'Copying…' : 'Copy'}</Button>
            <Button aria-label="Download Sanitized File" disabled={!ready} onClick={() => void handoff('download')}>
              <Download size={17} className="mr-2" />Download
            </Button>
          </div>
          {prepared && <div className="border-t border-emerald-200 pt-3 space-y-2">
            <p>{instruction}</p>
            <Button small variant="secondary" disabled={busy}
              onClick={() => void copyText(instruction, () => setSuccessMessage('AI instruction copied separately.'))}>
              Copy AI instruction only
            </Button>
          </div>}
          {!!exports.length && <Button small variant="secondary" disabled={isLoading || !!popupState} onClick={goToNextStep}>
            Restore a reply <ArrowRight size={16} className="ml-2" />
          </Button>}
        </div>
      </div>
    </section>
  );
}
