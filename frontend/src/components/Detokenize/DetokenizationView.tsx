import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useDropzone, FileRejection } from 'react-dropzone';
import { FileText, UploadCloud, XCircle, Download, WandSparkles, Type, Upload, Copy } from 'lucide-react';
import { checkSession, useAppStore } from '../../store/useAppStore';
import { Button } from '../common/Button';
import { Card } from '../common/Card';

import { readTextFile, downloadTextFile } from '../../utils/fileReader';
import { apiService, ReplyMismatch, ExportUnavailable, recoveryMessage, SessionExpired } from '../../services/api';
import { MAX_FILE_SIZE_BYTES } from '../../constants';

import type { ReplyReport } from '../../types';

export const DetokenizationView: React.FC = () => {
  const [namespace, selectExport] = useState('');
  const { activeCopy, exports, forgetExport, tokenMapId, detokenizedText, llmOutput, isLoading, copyText, beginRequest, setLlmOutput: updateReply, setDetokenizedText, setError, failReview, currentDocument, goToNextStep } = useAppStore();
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [pastedText, setPastedText] = useState<string>(llmOutput);
  const [errorFile, setErrorFile] = useState<string | null>(null);
  const [inputMode, setInputMode] = useState<'upload' | 'paste'>(llmOutput ? 'paste' : 'upload');
  const [report, setReport] = useState<ReplyReport | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const [feedback, setFeedback] = useState<{ id: number; message: string; failed: boolean } | null>(null);
  // Replace the live region child even for consecutive identical requests.
  const feedbackId = useRef(0);
  const notify = (message: string, failed = false) => {
    setFeedback({ id: ++feedbackId.current, message, failed });
  };
  useEffect(() => {
    if (detokenizedText) resultHeading.current?.focus();
  }, [detokenizedText]);
  useEffect(() => {
    if (!feedback || feedback.failed) return;
    const timer = window.setTimeout(() => setFeedback(null), 6000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const setLlmOutput = useCallback((text: string) => {
    setFeedback(null);
    setReport(null);
    updateReply(text);
  }, [updateReply]);
  useEffect(() => {
    if (namespace && !exports.some(item => item.namespace === namespace)) {
      selectExport('');
      setReport(null);
      setFeedback(null);
    }
  }, [exports, namespace]);
  const MAX_CHAR_LIMIT = 3000000;

  const onDrop = useCallback(async (acceptedFiles: File[], fileRejections: FileRejection[]) => {
    setLlmOutput('');
    setFileContent(null);
    setSelectedFile(null);
    setErrorFile(null);

    if (fileRejections.length > 0) {
      const firstRejection = fileRejections[0];
      const firstError = firstRejection.errors[0];
      if (firstError.code === 'file-too-large') {
        setErrorFile('File exceeds the 5 MB size limit.');
      } else {
        setErrorFile('Please choose one .txt file.');
      }
      return;
    }

    if (acceptedFiles.length === 0) {
      setErrorFile('Please upload a .txt file.');
      return;
    }

    const file = acceptedFiles[0];
    if (file.type !== 'text/plain') {
      setErrorFile('Only .txt files are supported.');
      return;
    }

    // Clear pasted text when a file is uploaded
    setPastedText('');
    const request = beginRequest();
    try {
      const content = await readTextFile(file);
      if (!request.current()) return;
      setSelectedFile(file);
      setFileContent(content);
      setLlmOutput(content);
    } catch {
      if (request.current()) setErrorFile('Could not read this file. Choose another .txt file and try again.');
    } finally {
      request.finish();
    }
  }, [setLlmOutput, beginRequest]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    disabled: isLoading,
    accept: {
      'text/plain': ['.txt'],
    },
    maxFiles: 1,
    maxSize: MAX_FILE_SIZE_BYTES,
  });

  const handleRemoveFile = () => {
    setSelectedFile(null);
    setFileContent(null);
    setErrorFile(null);
    setLlmOutput('');
  };

  const handlePastedTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const text = e.target.value;
    if (text.length > MAX_CHAR_LIMIT) {
      setPastedText(text);
      setLlmOutput('');
      setErrorFile(`Text exceeds maximum limit of ${MAX_CHAR_LIMIT.toLocaleString()} characters.`);
      return;
    }
    setErrorFile(null);
    
    // Clear file when text is pasted
    if (text.trim() && selectedFile) {
      setSelectedFile(null);
      setFileContent(null);
    }
    
    setPastedText(text);
    setLlmOutput(text);
  };

  const handleClearPastedText = () => {
    setPastedText('');
    setErrorFile(null);
    setLlmOutput('');
  };

  const toggleInputMode = () => {
    handleRemoveFile();
    setPastedText('');
    setInputMode(inputMode === 'upload' ? 'paste' : 'upload');
    setErrorFile(null);
  };

  const handleDetokenize = async () => {
    if (!llmOutput || !tokenMapId || !namespace || isLoading) return;

    setFeedback(null);
    setReport(null);
    setDetokenizedText('');
    const request = beginRequest();
    try {
      const response = await apiService.detokenize(tokenMapId, namespace, llmOutput);
      if (request.current() && await checkSession(namespace) && request.current()) {
        setReport(response.report);
        if (response.replacements) setDetokenizedText(response.detokenized_text, namespace);
      }
    } catch (err: unknown) {
      if (!request.current()) return;
      if (err instanceof ReplyMismatch) setReport(err.report);
      else if (err instanceof SessionExpired) failReview(recoveryMessage(err));
      else if (err instanceof ExportUnavailable) {
        forgetExport(namespace);
        selectExport('');
        setError('This export is no longer available. Return to review, prepare a new export and request a new reply.');
      } else setError(recoveryMessage(err));
    } finally {
      request.finish();
    }
  };

  // Stage a visible edit only. Require another exact server check before disclosure.
  const repairPrefix = () => {
    const fixed = llmOutput.replace(/\[[rR][fF]:([a-f0-9]{32}):[1-9][0-9]*\]/g,
      (token, id) => id === namespace ? '[RF:' + token.slice(4) : token);
    setSelectedFile(null);
    setFileContent(null);
    setInputMode('paste');
    setPastedText(fixed);
    setLlmOutput(fixed);
  };

  const hasResult = !!detokenizedText && !!currentDocument;
  const canShare = hasResult && !activeCopy && !isLoading;
  const shareResult = async (action: 'copy' | 'download') => {
    if (!canShare) return;
    setFeedback(null);
    const request = beginRequest();
    try {
      if (!await checkSession(namespace) || !request.current()) return;
    } finally {
      request.finish();
    }
    if (navigator.userActivation && !navigator.userActivation.isActive) {
      return notify('The browser interaction timed out during verification. Try again.', true);
    }
    if (action === 'copy') {
      return copyText(detokenizedText,
        () => notify('Sensitive restored text copied to clipboard.'),
        () => notify('Failed to copy text to clipboard. Try again or download the file.', true),
      );
    }
    try {
      downloadTextFile(detokenizedText, 'restored.txt');
      notify('Sensitive download requested. Check your browser for completion.');
    } catch {
      notify('Could not start the download. Check your browser and try again.', true);
    }
  };

  return (
    <div className="animate-fade-in h-full">
      <div className="mx-6 mb-4 text-sm">
        <label>Matching export
          <select className="block mt-1 mb-2 p-2 max-w-full" disabled={isLoading} value={namespace} onChange={event => {
            selectExport(event.target.value);
            setLlmOutput(llmOutput);
          }}>
            <option value="">Choose the export you shared</option>
            {exports.map(item => <option key={item.namespace} value={item.namespace}>
              Revision {item.revision} · {item.namespace}
            </option>)}
          </select>
        </label>
        <p>Only the last 10 exports in this live session are kept. Reset, expiry or restart makes them unavailable.</p>
        <p>Check the sensitive result carefully. A model can move valid placeholders into the wrong context.</p>
      </div>
      <div className="flex flex-col md:flex-row gap-6 md:px-6">
      <Card className="flex-1 min-w-0 p-6 flex flex-col min-h-[450px]">
        
        <div className="flex justify-center mb-4">
          <Button disabled={isLoading} onClick={toggleInputMode} variant="secondary" small>
            {inputMode === 'upload' ? (
              <>
                <Type className="mr-2" size={18} />
                Switch to Paste Text
              </>
            ) : (
              <>
                <Upload className="mr-2" size={18} />
                Switch to File Upload
              </>
            )}
          </Button>
        </div>

        {inputMode === 'upload' ? (
          /* File Upload Section */
          <div className="flex flex-col mb-4">
            <div
              {...getRootProps()}
              className={`border-2 border-dashed rounded-lg p-6 cursor-pointer transition-all duration-300
                ${isDragActive ? 'border-primary bg-primary bg-opacity-5 shadow-lg' : 'border-gray-300 hover:border-primary hover:bg-white hover:bg-opacity-30'}
              `}
            >
              <input {...getInputProps()} />
              <UploadCloud className="mx-auto text-gray-500 mb-2" size={32} />
              <p className="text-gray-600 text-sm text-center">
                {isDragActive ? 'Drop the file here ...' : 'Upload LLM output (.txt)'}
              </p>
            </div>

            {selectedFile && fileContent && (
              <div className="mt-4 p-3 glass-panel rounded-lg flex items-center justify-between animate-fade-in">
                <div className="flex items-center space-x-3">
                  <FileText className="text-primary" size={20} />
                  <p className="text-gray-800 font-medium text-sm">{selectedFile.name}</p>
                </div>
                <Button variant="danger" disabled={isLoading} onClick={handleRemoveFile} small>
                  Remove
                </Button>
              </div>
            )}
          </div>
        ) : (
          /* Paste Text Section */
          <div className="flex flex-col mb-4">
            <textarea
              disabled={isLoading}
              aria-label="AI reply"
              value={pastedText}
              onChange={handlePastedTextChange}
              placeholder="Paste LLM output here..."
              className="glass-panel p-4 rounded-lg resize-none text-gray-700 text-sm placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-primary transition-all h-36"
            />
            <div className="flex items-center justify-between mt-2">
              <span className="text-xs text-gray-500">
                {pastedText.length.toLocaleString()} / {MAX_CHAR_LIMIT.toLocaleString()}
              </span>
              {pastedText && (
                <Button variant="danger" disabled={isLoading} onClick={handleClearPastedText} small>
                  Clear
                </Button>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-col flex-grow">
          {errorFile && (
            <div role="alert" className="mb-2 text-red-600 flex items-center justify-center space-x-2 animate-fade-in">
              <XCircle size={20} />
              <span>{errorFile}</span>
            </div>
          )}
          <div className="glass-panel p-4 rounded-lg overflow-auto text-gray-700 whitespace-pre-wrap [overflow-wrap:anywhere] h-48">
            {llmOutput || 'Upload or paste LLM output to see content here...'}
          </div>
        </div>
      </Card>

      <Card className="flex-1 min-w-0 p-6 flex flex-col min-h-[450px]">
        <div className="flex justify-between items-center mb-4 flex-wrap gap-2">
          <h2 ref={resultHeading} tabIndex={-1} className="scroll-mt-24 text-xl font-bold text-gray-800">Restored text</h2>
          <div className="flex items-center gap-2">
            <Button onClick={handleDetokenize} loading={isLoading} disabled={!namespace || !llmOutput || !tokenMapId || isLoading}>
              {isLoading ? (
              'Detokenizing...'
            ) : (
              <>
                <WandSparkles className="mr-2 h-4 w-4" />
                Detokenize
              </>
            )}
            </Button>
          </div>
        </div>
        {report && (!detokenizedText || report.unused > 0 || report.missing_repeats > 0) && (
          <section role="alert" className="mb-4 rounded-lg border-l-4 border-orange-700 bg-orange-50 p-4 text-sm text-orange-950 space-y-2">
            {report.first_line > 0 ? <>
              <h3 className="font-bold">Nothing restored · Check line {report.first_line}</h3>
              <p>Altered or incomplete: {report.altered} · Unknown or foreign: {report.unknown}</p>
              {report.repairable > 0 && report.repairable === report.altered && !report.unknown ? <>
                <p>Only the RF prefix changed case. Fix it, review the reply, then choose Detokenize again.</p>
                <Button small variant="secondary" disabled={isLoading} onClick={repairPrefix}>
                  Fix RF capitalization ({report.repairable})
                </Button>
              </> : <p>Compare the reply with the selected export. Correct the placeholders or request a new reply.</p>}
            </> : <h3 className="font-bold">{detokenizedText ? 'Check for omissions' : 'No placeholders found. Check the selected export and reply.'}</h3>}
            <p>Unused placeholders: {report.unused} · Missing repeats: {report.missing_repeats}</p>
            {!!detokenizedText && <p>Only exact matches were restored. Verify that omissions were intentional before sharing.</p>}
          </section>
        )}
        <div className="rounded-lg bg-amber-50 border border-amber-400 text-amber-950 p-4 space-y-3">
          <p className="font-bold">Sensitive output</p>
          <p className="text-sm">Original values may be visible. Check the destination before sharing. Clipboard history may retain or sync this text.</p>
          <div tabIndex={0} className="glass-panel p-4 rounded-lg overflow-auto text-gray-700 whitespace-pre-wrap max-h-96 [overflow-wrap:anywhere]">
            {detokenizedText || 'Restored text will appear here.'}
          </div>
          <div className="flex gap-2 flex-wrap">
            <Button small onClick={() => void shareResult('copy')} disabled={!hasResult}
              aria-disabled={!canShare} className="min-h-11 aria-disabled:opacity-50" variant="secondary">
              <Copy className="mr-2" size={16} />Copy sensitive text
            </Button>
            <Button small className="min-h-11" onClick={() => void shareResult('download')} disabled={!hasResult || !!activeCopy} aria-disabled={!canShare} variant="secondary">
              <Download className="mr-2" size={16} />Download sensitive file
            </Button>
          </div>
          {detokenizedText && (
            <div className="min-h-14 text-sm">
              <div role="status" aria-atomic="true">
                {activeCopy ? 'Copying…' : feedback && !feedback.failed && (
                  <p key={feedback.id} className="rounded-lg bg-emerald-100 px-3 py-2 text-emerald-950">{feedback.message}</p>
                )}
              </div>
              {feedback?.failed && <p key={feedback.id} role="alert" className="rounded-lg bg-red-100 px-3 py-2 text-red-950">{feedback.message}</p>}
            </div>
          )}
        </div>
        {detokenizedText && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            <p id="finish-note" className="flex-1 min-w-[12rem] text-sm text-gray-700">
              Finish hides this preview. You can return to your reply until you start over.
            </p>
            <Button onClick={goToNextStep} disabled={!canShare} aria-describedby="finish-note">Finish</Button>
          </div>
        )}
      </Card>
      </div>
    </div>
  );
};
