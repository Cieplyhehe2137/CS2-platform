import { useState } from 'react';

/** Klucz czyta też skrypt w index.html, zanim strona się narysuje. */
const KEY = 'theme';

export function ThemeToggle() {
  const [light, setLight] = useState(document.documentElement.dataset.theme === 'light');
  const toggle = () => {
    const next = !light;
    if (next) document.documentElement.dataset.theme = 'light';
    else delete document.documentElement.dataset.theme;
    // Zablokowany zapis w przeglądarce: motyw zmieni się do zamknięcia karty.
    try { localStorage.setItem(KEY, next ? 'light' : 'dark'); } catch { /* bez zapisu */ }
    setLight(next);
  };
  const label = light ? 'Włącz ciemny motyw' : 'Włącz jasny motyw';
  return (
    <button className="theme" onClick={toggle} aria-label={label} title={label}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {light
          ? <path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z" />
          : <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>}
      </svg>
    </button>
  );
}
