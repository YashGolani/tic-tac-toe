import { useToasts } from '../hooks/useToasts';

export function Toasts() {
  const toasts = useToasts();
  return (
    <div id="toast-stack" className="toast-stack" aria-live="assertive">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone} show`}>{t.message}</div>
      ))}
    </div>
  );
}
