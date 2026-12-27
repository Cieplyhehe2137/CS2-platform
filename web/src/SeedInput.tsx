/** Lista z elementem przesuniętym na inne miejsce; reszta zachowuje kolejność. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = list.toSpliced(from, 1);
  next.splice(to, 0, list[from]!);
  return next;
}

/** Numer rozstawienia, który można wpisać, bo przy 64 drużynach same strzałki to dziesiątki kliknięć. */
export function SeedInput({ index, count, name, disabled, onMove }: {
  index: number; count: number; name: string; disabled: boolean; onMove: (to: number) => void;
}) {
  const save = (input: HTMLInputElement) => {
    const seed = Math.min(count, Math.max(1, Math.round(input.valueAsNumber || index + 1)));
    input.value = String(index + 1);
    if (seed !== index + 1) onMove(seed - 1);
  };
  return (
    <input key={index} className="seed-input" type="number" min={1} max={count} defaultValue={index + 1} disabled={disabled}
      aria-label={`Rozstawienie: ${name}`} onBlur={(e) => save(e.currentTarget)}
      onKeyDown={(e) => { if (e.key === 'Enter') save(e.currentTarget); }} />
  );
}
