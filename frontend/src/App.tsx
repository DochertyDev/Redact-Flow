import React, { useState, useEffect } from 'react';
import { Info } from 'lucide-react';
import { SessionTimer } from './components/Layout/SessionTimer';
import { checkSession, useAppStore } from './store/useAppStore';
import { Header } from './components/Layout/Header';
import { StepNavigator } from './components/Layout/StepNavigator';
import { FileUpload } from './components/Upload/FileUpload';
import { ReviewPanel } from './components/Review/ReviewPanel';
import { DetokenizationView } from './components/Detokenize/DetokenizationView';
import { DownloadPanel } from './components/Download/DownloadPanel';
import { ManualTokenizationPopup } from './components/common/ManualTokenizationPopup';
import { Document } from './types';

function App() {
  const {
    clock, unavailable, revision, currentDocument, tokenMapId, currentStep, goToNextStep,
    setCurrentDocument, error, cleanupWarning, dismissCleanupWarning, resetState,
  } = useAppStore();
  const [isDescriptionExpanded, setIsDescriptionExpanded] = useState(false);

  const handleFileSelect = (doc: Document | null) => {
    setCurrentDocument(doc);
  };

  const handleProceedToSanitize = () => {
    goToNextStep();
  };

  const stepContent: { [key: number]: { header: string; description: React.ReactNode; centered?: boolean } } = {
    1: {
      header: "Upload or Paste Document",
      description: <p className="text-gray-600">Upload a .txt file or paste your text directly to get started.</p>,
      centered: true,
    },
    3: {
      header: "Detokenize & Download",
      description: (
        <ol className="text-gray-600 space-y-2 list-none">
          <li><span className="font-bold">1.</span> Choose the matching export. Upload the LLM output as a file or paste it directly.</li>
          <li><span className="font-bold">2.</span> Click `Detokenize` to restore original values and review the results.</li>
          <li><span className="font-bold">3.</span> Copy or download the sensitive result as needed. Choose Finish to hide the preview.</li>
        </ol>
      ),
    },
    4: {
      header: "Preview hidden",
      description: <p className="text-gray-600">Starting over clears the current session. Keep your original and check your copy or download first.</p>,
      centered: true,
    },
  };

  const stepHeading = React.useRef<HTMLHeadingElement>(null);
  const previousStep = React.useRef(currentStep);
  useEffect(() => {
    if (currentStep >= 3 || previousStep.current === 4) stepHeading.current?.focus();
    previousStep.current = currentStep;
  }, [currentStep]);

  const renderStepComponent = () => {
    switch (currentStep) {
      case 1:
        return <FileUpload onFileSelect={handleFileSelect} onProceed={handleProceedToSanitize} />;
      case 2:
        return <ReviewPanel key={tokenMapId} />;
      case 3:
        return <DetokenizationView />;
      case 4:
        return <DownloadPanel />;
      default:
        return <FileUpload onFileSelect={handleFileSelect} onProceed={handleProceedToSanitize} />;
    }
  };

  return (
    <div className={currentStep === 2 ? "focus-review" : "min-h-screen text-gray-800 font-sans"}>
      {currentStep !== 2 && <Header />}
      <StepNavigator />
      <main className={currentStep === 2 ? undefined : "container mx-auto p-4 pt-6 pb-12"}>
        <SessionTimer />
        {stepContent[currentStep] && (
          <>
            <div className="flex items-center justify-center gap-2 mb-6">
              <h2 ref={stepHeading} tabIndex={-1} className="scroll-mt-24 text-2xl font-bold text-gray-800 text-center">{stepContent[currentStep].header}</h2>
              <button
                onClick={() => setIsDescriptionExpanded(!isDescriptionExpanded)}
                className="text-green-500 hover:text-green-600 transition-colors focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-opacity-50 rounded"
                aria-label="Toggle description"
              >
                <Info size={24} />
              </button>
            </div>
            {isDescriptionExpanded && (
              <div className="max-w-prose mx-auto mb-8">
                <div className={`glass-card p-4 rounded-lg ${stepContent[currentStep].centered ? 'text-center' : 'text-left'}`}>
                  {stepContent[currentStep].description}
                </div>
              </div>
            )}
          </>
        )}
        {cleanupWarning && (
          <div role="status" className="mx-auto mb-4 max-w-2xl rounded-lg border border-amber-400 bg-amber-50 p-4 text-amber-950">
            We could not confirm deletion of a previous token map. It may remain on the backend until it expires.
            <button className="ml-2 underline" onClick={dismissCleanupWarning}>Dismiss</button>
          </div>
        )}
        {error && (
          <div role="alert" className="mx-auto mb-4 max-w-2xl rounded-lg border border-red-400 bg-red-50 p-4 text-red-900">
            {error}
          </div>
        )}
        {unavailable || (currentStep === 2 && clock && clock.revision !== revision) ? (
          <div className="mx-auto max-w-2xl p-4">
            {unavailable ? (
              <button className="underline min-h-11" onClick={() => void checkSession()}>Retry session check</button>
            ) : (
              <p role="alert">The document changed elsewhere. Restore a retained reply or change document to start again.</p>
            )}
            {currentStep === 2 ? (
              <div role="region" aria-label="Original text" className="whitespace-pre-wrap break-words">{currentDocument?.text}</div>
            ) : (
              <button className="ml-4 underline min-h-11" onClick={resetState}>Start over</button>
            )}
          </div>
        ) : (!tokenMapId || clock) && renderStepComponent()}
      </main>
      <ManualTokenizationPopup />
    </div>
  );
}

export default App;
