import { useMemo, type RefObject } from 'react';
import { X } from 'lucide-react';
import { TokenInfo } from '../../types';

interface Props {
  dialog: RefObject<HTMLDialogElement | null>;
  tokens: TokenInfo[];
  onSelect: (token: TokenInfo) => void;
}

export function TokenSidebar({ dialog, tokens, onSelect }: Props) {
  const groups = useMemo(() => {
    const grouped = new Map<string, { first: TokenInfo; count: number }>();
    for (const token of tokens) {
      const group = grouped.get(token.token);
      if (group) group.count++;
      else grouped.set(token.token, { first: token, count: 1 });
    }
    return Array.from(grouped.values());
  }, [tokens]);

  return (
    <dialog className="review-dialog" aria-labelledby="matches-heading" ref={dialog}>
      <header>
        <h2 id="matches-heading">Hidden details</h2>
        <button aria-label="Close list" onClick={() => dialog.current?.close()}><X size={19} /></button>
      </header>
      {!groups.length && <p>No hidden details. Select missed text in the original to hide it.</p>}
      <ul>
        {groups.map(({ first, count }) => (
          <li key={first.token}>
            <button onClick={() => { dialog.current?.close(); onSelect(first); }}>
              <span>{first.originalValue}<small>{first.entityType} · Score {Math.round(first.score * 100)}%</small></span>
              <strong>×{count}</strong>
            </button>
          </li>
        ))}
      </ul>
    </dialog>
  );
}
