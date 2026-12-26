import { useState } from 'react';
import type { MatchView } from '../../src/shared/play.ts';
import { MatchHead } from './MatchCard.tsx';
import { MatchGrid, roundsOf, teamNames, THIRD_PLACE } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

export function BracketTab(props: PlayProps) {
  const { tournament } = props;
  const [selected, setSelected] = useState<string | null>(null);
  const stage = tournament.play.find((entry) => entry.format === 'single_elimination');
  if (!stage) return <p className="muted">Drabinka pojawi się po zakończeniu pierwszej fazy.</p>;

  const nameOf = teamNames(tournament);
  const third = stage.matches.find((match) => match.key === THIRD_PLACE);
  const picked = stage.matches.find((match) => match.key === selected);
  const slot = (match: MatchView) => (
    <button className="match" aria-pressed={match.key === selected} onClick={() => setSelected(match.key === selected ? null : match.key)}>
      <MatchHead match={match} nameOf={nameOf} />
    </button>
  );
  return (
    <section>
      <h2>{stage.position > 1 ? 'Playoffy' : 'Drabinka'}</h2>
      <div className="bracket" tabIndex={0} role="group" aria-label="Drabinka, przewijana w poziomie">
        {roundsOf(stage).map((round) => (
          <div key={round.name} className="round">
            <h3>{round.name}</h3>
            <div className="column">
              {round.matches.map((match) => <div key={match.key} className="slot">{slot(match)}</div>)}
            </div>
          </div>
        ))}
      </div>
      {third && <div className="third"><h3>Mecz o 3. miejsce</h3>{slot(third)}</div>}
      {picked
        ? <div className="picked"><h3>Wybrany mecz</h3><MatchGrid key={picked.key} {...props} matches={[{ stage, match: picked }]} labels open /></div>
        : <p className="muted small">Kliknij mecz, żeby zobaczyć mapy.</p>}
    </section>
  );
}
