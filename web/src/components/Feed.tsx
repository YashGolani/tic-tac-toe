import type { LogEntry } from '../hooks/useGame';

export function Feed({ entries }: { entries: LogEntry[] }) {
  return (
    <ol id="log" className="log" aria-live="polite">
      {entries.map((e) => (
        <li key={e.id} className={`log-item ${e.tone ?? ''}`}>
          <span className="log-time">{e.time}</span>
          <span className="log-text">{e.text}</span>
        </li>
      ))}
    </ol>
  );
}
