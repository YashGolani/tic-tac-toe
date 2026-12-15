import { useEffect, useRef } from 'react';

interface ConfirmDialogProps {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Small confirmation modal (used before a destructive action such as Reset).
 * Escape and a click on the backdrop cancel; focus moves to Cancel on open so
 * an accidental Enter does not confirm.
 */
export function ConfirmDialog({
  title, body, confirmLabel, cancelLabel = 'Cancel', busy = false, onConfirm, onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div
      id="confirm-overlay"
      className="confirm-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="confirm-card">
        <h2 id="confirm-title" className="confirm-title">{title}</h2>
        <p id="confirm-body" className="confirm-body">{body}</p>
        <div className="confirm-actions">
          <button
            id="btn-confirm-cancel"
            ref={cancelRef}
            className="btn btn-ghost"
            type="button"
            onClick={onCancel}
          >
            {cancelLabel}
          </button>
          <button
            id="btn-confirm-ok"
            className="btn btn-danger"
            type="button"
            disabled={busy}
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
