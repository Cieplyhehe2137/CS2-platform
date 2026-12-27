import { useState } from 'react';
import type { FormEvent } from 'react';
import { MAX_REPORT } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { useSession } from './session.tsx';

/** Zgłoszenie drużyny albo turnieju do administratora strony. */
export function ReportForm({ path, label, hint }: { path: string; label: string; hint: string }) {
  const { user } = useSession();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('POST', `${path}/report`, { reason });
      setSent(true);
    } catch (cause) {
      setError(messageOf(cause));
    }
    setBusy(false);
  };
  return (
    <details className="report">
      <summary>{label}</summary>
      {sent ? <p role="status">Dziękujemy. Administrator dostał zgłoszenie.</p>
        : !user ? <p className="muted">Zaloguj się, żeby wysłać zgłoszenie.</p> : (
          <form className="card" onSubmit={send}>
            <label>{hint}
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={MAX_REPORT} required />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            <button disabled={busy}>Wyślij zgłoszenie</button>
          </form>
        )}
    </details>
  );
}
