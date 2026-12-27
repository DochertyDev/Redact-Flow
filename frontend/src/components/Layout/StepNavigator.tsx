import React from 'react';
import { CheckCircle, ArrowLeft, ArrowRight, FilePenLine, Replace } from 'lucide-react';
import { canAdvance, useAppStore } from '../../store/useAppStore';
import { Button } from '../common/Button';
import { Tooltip } from '../common/Tooltip';

export const StepNavigator: React.FC = () => {
  const state = useAppStore();
  const { currentStep, goToNextStep, goToPreviousStep, isLoading, revertingToken } = state;

  if (currentStep === 2) {
    return (
      <header className="review-header">
        <h1>
          <svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor">
            <rect x="1" y="3" width="30" height="7" rx="3.5" />
            <rect x="1" y="12.5" width="21" height="7" rx="3.5" />
            <rect x="1" y="22" width="12" height="7" rx="3.5" />
          </svg>
          RedactFlow
        </h1>
        <nav aria-label="Document steps">
          <span aria-current="step"><FilePenLine size={17} />Review</span>
          <button aria-label="Next Step" aria-describedby="restore-label" onClick={goToNextStep}
            disabled={!canAdvance(state)}><Replace size={17} /><span id="restore-label">Restore reply</span></button>
        </nav>
        <button aria-label="Previous Step" title="Return to input and clear this review"
          disabled={isLoading || !!revertingToken || !!state.popupState}
          onClick={goToPreviousStep}><ArrowLeft size={18} />Change document</button>
      </header>
    );
  }

  const steps = [
    { id: 1, name: 'Upload' },
    { id: 2, name: 'Sanitize' },
    { id: 3, name: 'Detokenize' },
  ];

  return (
        <nav className="w-full glass-card rounded-none p-4 mt-16 border-b border-white border-opacity-20 flex items-center">
          <div className="flex items-center justify-center gap-x-4 w-full"> {/* Added wrapper div with flex, items-center, justify-center, and gap-x-4 */}
            <Tooltip content="Previous Step">
              <Button aria-label="Previous Step" onClick={goToPreviousStep} disabled={currentStep <= 1 || isLoading || !!revertingToken} small variant="secondary" className="!p-2">
                <ArrowLeft size={20} />
              </Button>
            </Tooltip>
    
            <ol className="flex justify-center space-x-4">
              {steps.map((step) => (
                <li key={step.id} className="flex items-center space-x-2">
                  {step.id < currentStep ? (
                    <CheckCircle className="text-success" size={20} />
                  ) : (
                    <div
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold transition-all duration-300 ease-in-out
                        ${step.id === currentStep ? 'bg-primary text-white shadow-md shadow-primary/30' : 'bg-gray-300 bg-opacity-50 text-gray-600 backdrop-blur-sm'}
                      `}
                    >
                      {step.id}
                    </div>
                  )}
                  <span
                    className={`text-sm font-medium hidden md:block
                      ${step.id === currentStep ? 'text-gray-800' : 'text-gray-600'}
                    `}
                  >
                    {step.name}
                  </span>
                </li>
              ))}
            </ol>
    
            <Tooltip content="Next Step">
              <Button aria-label="Next Step" onClick={goToNextStep} disabled={currentStep >= 3 || !canAdvance(state)} small variant="secondary" className="!p-2">
                <ArrowRight size={20} />
              </Button>
            </Tooltip>
          </div>
        </nav>
  );
};
