import { useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { MAX_DESCRIPTION, MAX_IMAGE_BYTES, MAX_PRIZE, MAX_PRIZE_NAME, MAX_PRIZES } from '../../src/shared/tournament.ts';
import type { Prize, TournamentDetails } from '../../src/shared/tournament.ts';
import { toLocalInput } from './format.ts';
import type { PlayProps } from './play-helpers.tsx';

/** Opis, nagrody, koniec i obrazek. Organizator zmienia je kiedy chce, także po turnieju. */
export function DetailsForm({ tournament, busy, change }: PlayProps) {
  const [description, setDescription] = useState(tournament.description);
  const [prizes, setPrizes] = useState<Prize[]>(tournament.prizes);
  const [endsAt, setEndsAt] = useState(tournament.endsAt ? toLocalInput(new Date(tournament.endsAt)) : '');
  const [saved, setSaved] = useState(false);
  const update = (index: number, values: Partial<Prize>) =>
    setPrizes(prizes.map((entry, i) => (i === index ? { ...entry, ...values } : entry)));
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const body: TournamentDetails = { description, prizes, endsAt: endsAt ? new Date(endsAt).toISOString() : null };
    setSaved(await change('PUT', '/details', body));
  };
  return (
    <details>
      <summary>Strona turnieju: opis, nagrody, obrazek</summary>
      <ImageField tournament={tournament} busy={busy} change={change} />
      <form className="card" onSubmit={save} onChange={() => setSaved(false)}>
        <label>Opis widoczny w przeglądzie. Adresy https zamienią się w odnośniki.
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={6} maxLength={MAX_DESCRIPTION} />
        </label>
        <label>Planowany koniec turnieju (możesz zostawić puste)
          <input type="datetime-local" value={endsAt} min={toLocalInput(new Date(tournament.startsAt))} onChange={(e) => setEndsAt(e.target.value)} />
        </label>
        <fieldset className="prizes">
          <legend>Nagrody</legend>
          {prizes.map((entry, index) => (
            <div className="prize" key={index}>
              <input aria-label={`Nagroda ${index + 1}: za co`} value={entry.name} onChange={(e) => update(index, { name: e.target.value })} maxLength={MAX_PRIZE_NAME} required />
              <input aria-label={`Nagroda ${index + 1}: co`} value={entry.prize} onChange={(e) => update(index, { prize: e.target.value })} placeholder="np. 500 zł" maxLength={MAX_PRIZE} required />
              <button type="button" className="quiet danger" aria-label={`Usuń nagrodę ${index + 1}`}
                onClick={() => { setSaved(false); setPrizes(prizes.filter((_, i) => i !== index)); }}>Usuń</button>
            </div>
          ))}
          {prizes.length < MAX_PRIZES && (
            <button type="button" className="quiet"
              onClick={() => { setSaved(false); setPrizes([...prizes, { name: `${prizes.length + 1}. miejsce`, prize: '' }]); }}>Dodaj nagrodę</button>
          )}
        </fieldset>
        <div className="map-row"><button disabled={busy}>Zapisz stronę turnieju</button>{saved && <span className="muted" role="status">Zapisane</span>}</div>
      </form>
    </details>
  );
}

function ImageField({ tournament: { imageUrl }, busy, change }: PlayProps) {
  const [problem, setProblem] = useState('');
  const upload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const isTooBig = file.size > MAX_IMAGE_BYTES;
    setProblem(isTooBig ? 'Obrazek może mieć najwyżej 1 MB.' : '');
    if (!isTooBig) void change('PUT', '/image', file);
  };
  return (
    <div className="card">
      {imageUrl && <img className="banner" src={imageUrl} alt="Obecny obrazek turnieju" />}
      <label>
        Obrazek (PNG, JPG lub WebP, do 1 MB). Najlepiej poziomy, 1200 x 630. Na stronie góra i dół mogą zostać przycięte.
        <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={upload} />
      </label>
      {problem && <p className="error" role="alert">{problem}</p>}
      {imageUrl && <button className="quiet danger" disabled={busy} onClick={() => window.confirm('Usunąć obrazek turnieju?') && change('DELETE', '/image')}>Usuń obrazek</button>}
    </div>
  );
}
