import { HighlightedSegment } from '../../utils/textHighlighter';
import { TokenInfo } from '../../types';

interface TokenHighlightProps {
  segment: HighlightedSegment;
  disabled: boolean;
  onTokenClick: (token: TokenInfo) => void;
}

export function TokenHighlight({ segment, disabled, onTokenClick }: TokenHighlightProps) {
  const { tokenInfo, text } = segment;
  if (!segment.isToken || !tokenInfo) return <>{text}</>;
  return (
    <button type="button" className="review-mark" disabled={disabled}
      onClick={() => onTokenClick(tokenInfo)}>{text}</button>
  );
}
