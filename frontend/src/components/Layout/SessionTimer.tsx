import { useEffect, useState } from 'react';
import { expireIfDue, refreshSession, remaining, useAppStore } from '../../store/useAppStore';

export function SessionTimer() {
  const { clock, unavailable, tokenMapId } = useAppStore();
  const [, tick] = useState(0);
  useEffect(() => {
    if (!clock) return;
    let timer: number;
    function update() {
      window.clearTimeout(timer);
      if (!clock || expireIfDue()) return;
      tick(value => value + 1);
      timer = window.setTimeout(update, Math.min(1000, Math.max(1, remaining(clock))));
    }
    update();
    // Only web sessions can be changed by another client. The private
    // desktop worker allows one operation at a time and signals loss.
    function resume() {
      update();
      if (!document.hidden && !window.electron) refreshSession();
    }
    const poll = !window.electron && window.setInterval(refreshSession, 30000);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      if (poll) window.clearInterval(poll);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [clock]);

  if (!tokenMapId) return null;
  const seconds = clock ? Math.max(0, Math.ceil(remaining(clock) / 1000)) : 0;
  return (
    <p role="timer" className="py-1 text-center text-sm text-slate-700 tabular-nums">
      {unavailable ? 'Session unverified' : !clock ? 'Checking session…' :
        <>Revision {clock.revision} · Expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</>}
    </p>
  );
}
