/** Dzień w strefie przeglądarki jako RRRR-MM-DD, bo o niej myśli ktoś, kto patrzy na kalendarz. */
export function dayOf(date: Date): string {
  const pad = (value: number, length = 2) => String(value).padStart(length, '0');
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export const monthOf = (day: string): string => day.slice(0, 7);

/** Dzień z adresu strony może być dowolnym tekstem. */
export function isDay(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

export function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
}

/** Dni miesiąca w pełnych tygodniach od poniedziałku; `null` to dzień sąsiedniego miesiąca. */
export function monthGrid(month: string): (string | null)[] {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const before = (new Date(Date.UTC(year, number - 1, 1)).getUTCDay() + 6) % 7;
  return Array.from({ length: Math.ceil((before + count) / 7) * 7 }, (_, index) => {
    const day = index - before + 1;
    return day < 1 || day > count ? null : `${month}-${String(day).padStart(2, '0')}`;
  });
}

/** Dzień pokazany na początku: dzisiejszy albo najbliższy z meczami, a po turnieju ostatni. */
export function startingDay(days: string[], today: string): string | undefined {
  const sorted = days.toSorted();
  return sorted.find((day) => day >= today) ?? sorted.at(-1);
}
