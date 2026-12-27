import React from 'react';
import { useAppStore } from '../../store/useAppStore';
import { Button } from '../common/Button';
import { Card } from '../common/Card';
import { FileText, RotateCcw } from 'lucide-react';

export const DownloadPanel: React.FC = () => {
  const { resetState } = useAppStore();

  return (
    <Card className="p-8 max-w-2xl mx-auto mt-10 text-center animate-fade-in">
      <FileText className="mx-auto text-gray-600 mb-6" size={64} />
      <div>
        <h2 className="text-2xl font-bold text-gray-800 mb-4">Keep your reply or start over?</h2>
        <p className="text-gray-600">Previous Step returns to your reply. Choose the matching export and restore again to see the preview. Start Over clears this session and requests deletion of its token map.</p>
      </div>

      <div className="mt-8 flex justify-center">
        <Button variant="secondary" onClick={resetState}>
          <RotateCcw className="mr-2 h-5 w-5" />
          Start Over
        </Button>
      </div>
    </Card>
  );
};
