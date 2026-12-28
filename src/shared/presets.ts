import type { BestOf } from '../engine/match.ts';
import type { StageConfig } from './tournament.ts';

const SWISS: StageConfig = { format: 'swiss', bestOf: 3, decidingBestOf: 3 };
const PLAYOFFS: StageConfig = { format: 'single_elimination', bestOf: 3, finalBestOf: 5, thirdPlace: false };
const GSL = (groups: number, advance: number, openingBestOf: BestOf = 3): StageConfig =>
  ({ format: 'group_brackets', elimination: 'double', openingBestOf, bestOf: 3, groups, advance });
/** Układy z dużych turniejów z 2026 roku. */
export const PRESETS: { name: string; teams: number; stages: StageConfig[] }[] = [
  { name: 'Major: trzy fazy Swiss i playoffy', teams: 32, stages: [
    { format: 'swiss', bestOf: 1, decidingBestOf: 3 }, { format: 'swiss', bestOf: 1, decidingBestOf: 3, joining: 8 }, { ...SWISS, joining: 8 }, PLAYOFFS,
  ] },
  { name: 'ESL Pro League: dwie fazy Swiss i playoffy', teams: 24, stages: [SWISS, { ...SWISS, joining: 8 }, { ...PLAYOFFS, thirdPlace: true }] },
  { name: 'IEM: play-in, dwie grupy i playoffy', teams: 24, stages: [GSL(1, 8), { ...GSL(2, 3), joining: 8 }, PLAYOFFS] },
  { name: 'PGL: Swiss i playoffy', teams: 16, stages: [SWISS, PLAYOFFS] },
  { name: 'Esports World Cup: grupy GSL i playoffy', teams: 16, stages: [GSL(4, 2, 1), PLAYOFFS] },
  { name: 'BLAST Bounty: sama drabinka', teams: 32, stages: [PLAYOFFS] },
  { name: 'Kwalifikacje: 16 drużyn, 2 awanse', teams: 16, stages: [GSL(1, 2)] },
];
