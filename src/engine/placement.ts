import { THIRD_PLACE_ID, singleEliminationMatches } from './single-elimination.ts';
import { doubleEliminationMatches } from './double-elimination.ts';
import { groupBracketStandings } from './group-brackets.ts';
import { groupStandings } from './groups.ts';
import type { TeamId } from './match.ts';
import type { BracketState, QualifierState } from './playoffs.ts';
import { swissStandings } from './swiss.ts';

/** Zajęte miejsce; drużyny, których nic nie rozstrzygnęło, dzielą przedział, np. od 5 do 8. */
export interface Place {
  from: number;
  to: number;
}

/** Jak daleko drużyny zaszły w skończonej fazie; więcej znaczy lepiej, a tyle samo to remis. */
function levels(state: QualifierState | BracketState): Map<TeamId, number> {
  if (state.format === 'swiss') return new Map(swissStandings(state).map((row) => [row.team, row.wins - row.losses]));
  if (state.format === 'groups') {
    const seen = new Map<number, number>();
    return new Map(groupStandings(state).map(({ team, group }) => {
      const position = (seen.get(group) ?? 0) + 1;
      seen.set(group, position);
      return [team, -position];
    }));
  }
  if (state.format === 'group_brackets') return new Map(groupBracketStandings(state).map(({ team, place }) => [team, -place]));
  const found = new Map<TeamId, number>(state.teams.map((team) => [team, Infinity]));
  if (state.format === 'single_elimination') {
    for (const { id, round, winner, loser } of singleEliminationMatches(state)) {
      // Mecz o trzecie miejsce rozdziela przegranych półfinałów, a ci odpadli rundę przed finałem.
      if (id === THIRD_PLACE_ID) {
        if (winner !== null) found.set(winner, round - 0.5);
      } else if (loser !== null) found.set(loser, round);
    }
  } else {
    // Porażka w drabince wygranych jeszcze nie wyrzuca z turnieju.
    for (const { bracket, round, loser } of doubleEliminationMatches(state)) {
      if (bracket !== 'upper' && loser !== null) found.set(loser, bracket === 'final' ? 1000 : round);
    }
  }
  return found;
}

/** Miejsca w skończonym turnieju. Kto wszedł do późniejszej fazy, jest wyżej niż każdy, kto do niej nie wszedł. */
export function placesOf(stages: readonly (QualifierState | BracketState)[]): Map<TeamId, Place> {
  const places = new Map<TeamId, Place>();
  for (const state of stages.toReversed()) {
    const left = [...levels(state)].filter(([team]) => !places.has(team));
    const start = places.size;
    for (const [team, level] of left) {
      const better = left.filter(([, other]) => other > level).length;
      const equal = left.filter(([, other]) => other === level).length;
      places.set(team, { from: start + better + 1, to: start + better + equal });
    }
  }
  return places;
}
