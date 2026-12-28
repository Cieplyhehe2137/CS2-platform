import type { BestOf } from '../../src/engine/match.ts';
import { allowedTeamCounts, isBracketConfig, MAX_STAGES, stuckStage } from '../../src/shared/tournament.ts';
import type { StageConfig } from '../../src/shared/tournament.ts';

const GROUPS = Array.from({ length: 16 }, (_, index) => index + 1);
const JOINING = Array.from({ length: 33 }, (_, index) => index);
const ADVANCE = [1, 2, 3, 4, 5, 6, 7, 8];
const NAMES: Record<StageConfig['format'], string> = {
  swiss: 'Swiss',
  groups: 'Grupy, każdy z każdym',
  group_brackets: 'Grupy z drabinką (GSL) i kwalifikacje',
  single_elimination: 'Single Elimination',
  double_elimination: 'Double Elimination',
};

const DEFAULTS: Record<StageConfig['format'], StageConfig> = {
  swiss: { format: 'swiss', bestOf: 1, decidingBestOf: 3 },
  groups: { format: 'groups', bestOf: 1, groups: 4, advance: 2 },
  group_brackets: { format: 'group_brackets', elimination: 'double', openingBestOf: 3, bestOf: 3, groups: 4, advance: 2 },
  single_elimination: { format: 'single_elimination', bestOf: 3, finalBestOf: 3, thirdPlace: false },
  double_elimination: { format: 'double_elimination', bestOf: 3, finalBestOf: 3 },
};
export const DEFAULT_STAGES = [DEFAULTS.swiss, DEFAULTS.single_elimination];

const isPlayable = (stages: StageConfig[]) => allowedTeamCounts(stages).length > 0;
const withAdvance = (stages: StageConfig[], index: number, advance: number) =>
  stages.map((stage, i) => (i === index && 'advance' in stage ? { ...stage, advance } : stage));

/**
 * Dopasowuje liczbę awansujących z grup do reszty faz, gdy obecna przestała pasować.
 * W ostatniej fazie każda grupa ma jednego zwycięzcę.
 */
export function fitStages(stages: StageConfig[]): StageConfig[] {
  const last = stages.length - 1;
  let fitted = stages[last]!.format === 'groups' ? withAdvance(stages, last, 1) : stages;
  for (let index = 0; index < last && !isPlayable(fitted); index++) {
    const candidates = ADVANCE.map((advance) => withAdvance(fitted, index, advance));
    fitted = candidates.find(isPlayable) ?? fitted;
  }
  return fitted;
}

/** Dlaczego tego układu faz nie da się rozegrać. */
export function stagesProblem(stages: StageConfig[]): string | null {
  const stuck = stuckStage(stages);
  if (!stuck) return null;
  const stage = stages[stuck.position - 1]!;
  if (stuck.position === 1 && stages.some(({ joining }) => joining)) return 'Do pierwszej fazy nie zostaje dość drużyn. Zmień ją albo liczbę drużyn dochodzących później.';
  if (stuck.position === 1) return 'Takich grup nie da się wypełnić. Zmień ich liczbę albo liczbę awansujących.';
  const needs = stage.format === 'swiss' ? 'Swiss przyjmuje tylko 8 albo 16'
    : stage.format === 'groups' ? 'tyle nie wypełni grup po co najmniej 3 drużyny, z których ktoś odpadnie'
      : stage.format === 'group_brackets' ? 'z tylu nie wyłoni się w grupach dokładnie tylu awansujących'
        : 'drabinka potrzebuje od 4 do 64';
  return `Do fazy ${stuck.position} weszłoby drużyn: ${stuck.teams}, a ${needs}. Zmień wcześniejszą fazę albo tę.`;
}

/** Od jednej do czterech faz; drabinka może stać tylko na końcu. */
export function StagesField({ stages, onChange }: { stages: StageConfig[]; onChange: (stages: StageConfig[]) => void }) {
  const set = (index: number, stage: StageConfig) => onChange(stages.map((entry, i) => (i === index ? stage : entry)));
  const add = () => {
    const before = isBracketConfig(stages.at(-1)!) ? stages.length - 1 : stages.length;
    // Ostatnie grupy miały po jednym zwycięzcy, a teraz ktoś ma z nich awansować.
    const current = stages.at(-1)!.format === 'groups' ? withAdvance(stages, stages.length - 1, 2) : stages;
    const candidates = [DEFAULTS.swiss, DEFAULTS.groups].map((stage) => current.toSpliced(before, 0, stage));
    onChange(candidates.find((entry) => isPlayable(fitStages(entry))) ?? candidates[0]!);
  };
  const boSelect = (label: string, value: BestOf, save: (value: BestOf) => void, final = false) => (
    <label>
      {label}
      <select value={value} onChange={(e) => save(Number(e.target.value) as BestOf)}>
        <option value={1}>BO1</option>
        <option value={3}>BO3</option>
        {final && <option value={5}>BO5</option>}
      </select>
    </label>
  );
  const fields = (stage: StageConfig, index: number) => {
    const isLast = index === stages.length - 1;
    if (stage.format === 'swiss') {
      return (
        <>
          {boSelect('Mecze', stage.bestOf, (bestOf) => set(index, { ...stage, bestOf }))}
          {boSelect('O awans i odpadnięcie', stage.decidingBestOf, (decidingBestOf) => set(index, { ...stage, decidingBestOf }))}
        </>
      );
    }
    if (stage.format === 'groups' || stage.format === 'group_brackets') {
      const isTable = stage.format === 'groups';
      const fitting = ADVANCE.filter((advance) => isPlayable(withAdvance(stages, index, advance)));
      return (
        <>
          <label>
            Liczba grup
            <select value={stage.groups} onChange={(e) => set(index, { ...stage, groups: Number(e.target.value) })}>
              {GROUPS.map((count) => <option key={count} value={count}>{count === 1 ? `1 (${isTable ? 'wspólna tabela' : 'jedna drabinka'})` : count}</option>)}
            </select>
          </label>
          {!isTable && (
            <label>
              Odpada się po
              <select value={stage.elimination} onChange={(e) => set(index, { ...stage, elimination: e.target.value as 'single' | 'double' })}>
                <option value="double">drugiej porażce</option>
                <option value="single">pierwszej porażce</option>
              </select>
            </label>
          )}
          {(!isLast || !isTable) && (
            <label>
              {stage.groups === 1 ? 'Awansuje drużyn' : 'Awans z każdej grupy'}
              <select value={stage.advance} onChange={(e) => set(index, { ...stage, advance: Number(e.target.value) })}>
                {(fitting.length > 0 ? fitting : ADVANCE).map((count) => <option key={count}>{count}</option>)}
              </select>
            </label>
          )}
          {!isTable && boSelect('Pierwsza runda', stage.openingBestOf, (openingBestOf) => set(index, { ...stage, openingBestOf }))}
          {boSelect(isTable ? 'Mecze' : 'Dalsze mecze', stage.bestOf, (bestOf) => set(index, { ...stage, bestOf }))}
        </>
      );
    }
    return (
      <>
        {boSelect('Mecze', stage.bestOf, (bestOf) => set(index, { ...stage, bestOf }))}
        {boSelect(stage.format === 'double_elimination' ? 'Wielki finał' : 'Finał', stage.finalBestOf, (finalBestOf) => set(index, { ...stage, finalBestOf }), true)}
        {stage.format === 'single_elimination' && (
          <label className="check">
            <input type="checkbox" checked={stage.thirdPlace} onChange={(e) => set(index, { ...stage, thirdPlace: e.target.checked })} />
            Mecz o 3. miejsce
          </label>
        )}
      </>
    );
  };
  /** Tylko takie liczby, przy których cały turniej da się rozegrać; obecna zostaje, żeby było widać, co zmienić. */
  const joiningField = (stage: StageConfig, index: number) => {
    const current = stage.joining ?? 0;
    const withJoining = (joining: number) => stages.map((entry, i) => (i === index ? { ...entry, joining } : entry));
    const counts = JOINING.filter((count) => count === 0 || count === current || isPlayable(fitStages(withJoining(count))));
    return counts.length > 1 && (
      <label>
        Od tej fazy najwyżej rozstawione
        <select value={current} onChange={(e) => onChange(withJoining(Number(e.target.value)))}>
          {counts.map((count) => <option key={count} value={count}>{count === 0 ? 'żadne' : `drużyny: ${count}`}</option>)}
        </select>
      </label>
    );
  };
  const formats = Object.keys(NAMES) as StageConfig['format'][];
  const problem = stagesProblem(stages);

  return (
    <div className="stages">
      {stages.map((stage, index) => (
        <fieldset key={index} className="stage">
          <legend>Faza {index + 1}</legend>
          <label>
            Format
            <select value={stage.format} onChange={(e) => set(index, { ...DEFAULTS[e.target.value as StageConfig['format']], ...(stage.joining ? { joining: stage.joining } : {}) })}>
              {formats.filter((format) => index === stages.length - 1 || !isBracketConfig(DEFAULTS[format]))
                .map((format) => <option key={format} value={format}>{NAMES[format]}</option>)}
            </select>
          </label>
          {fields(stage, index)}
          {index > 0 && joiningField(stage, index)}
          {stages.length > 1 && (
            <button type="button" className="quiet danger" aria-label={`Usuń fazę ${index + 1}`} onClick={() => onChange(stages.toSpliced(index, 1).map((entry, i) => (i === 0 ? { ...entry, joining: 0 } : entry)))}>Usuń fazę</button>
          )}
        </fieldset>
      ))}
      {problem && <p className="error" role="alert">{problem}</p>}
      {stages.length < MAX_STAGES && <button type="button" className="quiet" onClick={add}>Dodaj fazę</button>}
    </div>
  );
}
