import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { MAX_REPORT } from '../../src/shared/api.ts';
import type { OrganizerRequest } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { formatDate } from './format.ts';

/** Prośba o rolę organizatora; decyduje administrator. */
export function OrganizerRequestForm() {
  const [request, setRequest] = useState<OrganizerRequest | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<OrganizerRequest>('GET', '/organizer-request').then(setRequest, (cause) => setError(messageOf(cause)));
  }, []);
  const send = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      setRequest(await api<OrganizerRequest>('POST', '/organizer-request', { note }));
      setNote('');
    } catch (cause) {
      setError(messageOf(cause));
    }
    setBusy(false);
  };
  const waits = request?.againAt && Date.parse(request.againAt) > Date.now();
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      {request?.status === 'pending' && <p>Twój wniosek czeka na decyzję administratora.</p>}
      {request?.status === 'rejected' && <p>Administrator odrzucił Twój wniosek.{waits && ` Możesz poprosić ponownie od ${formatDate(request.againAt!)}.`}</p>}
      {request && request.status !== 'pending' && !waits && (
        <form className="card" onSubmit={send}>
          <label>Napisz krótko, jaki turniej chcesz zrobić i dla kogo. Możesz podać link, np. do Discorda.
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={4} maxLength={MAX_REPORT} required />
          </label>
          <button disabled={busy}>Poproś o rolę organizatora</button>
        </form>
      )}
    </>
  );
}
