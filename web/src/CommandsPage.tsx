import { useTitle } from './useTitle.ts';

interface Command { name: string; short?: string; effect: string }

// Nazwy i działanie według kodu MatchZy 0.9.3; przy zmianie wersji sprawdź je ponownie.
const REFEREE: Command[] = [
  { name: '.forcepause', short: '.fp', effect: 'Pauza sędziego. Zaczyna się w najbliższym czasie na zakupy, a gracze nie mogą jej zdjąć. Nie działa w przerwie między połowami ani podczas pauzy taktycznej.' },
  { name: '.forceunpause', short: '.fup', effect: 'Wznawia mecz po pauzie sędziego albo technicznej. Pauza taktyczna kończy się sama.' },
  { name: '.restore 11', effect: 'Cofa mapę do stanu po 11 rundach i zatrzymuje mecz. Potem wznów go przez .fup. Działa dopiero po starcie meczu.' },
  { name: '.forcestart', short: '.start', effect: 'Zaczyna mecz z rozgrzewki, nawet jeśli nie wszyscy są gotowi.' },
  { name: '.asay tekst', effect: 'Wiadomość na czacie do wszystkich, oznaczona jako od admina.' },
  { name: '.settings', effect: 'Pokazuje Ci ustawienia meczu, np. ilu graczy musi być gotowych.' },
];

const PLAYERS: Command[] = [
  { name: '.ready', short: '.r', effect: 'Gracz jest gotowy. Mecz rusza, gdy gotowa jest cała piątka w obu drużynach.' },
  { name: '.unready', short: '.ur', effect: 'Gracz cofa gotowość.' },
  { name: '.stay', effect: 'Po wygranej rundzie nożowej: drużyna zostaje na swojej stronie.' },
  { name: '.switch', effect: 'Po wygranej rundzie nożowej: drużyna zmienia stronę.' },
  { name: '.tac', effect: 'Pauza taktyczna. Kończy się sama, a liczba na mapę jest ograniczona.' },
  { name: '.tech', short: '.pause', effect: 'Pauza techniczna, np. gdy kogoś rozłączyło.' },
  { name: '.unpause', short: '.up', effect: 'Koniec pauzy technicznej. Muszą to wpisać obie drużyny.' },
];

const DANGEROUS: Command[] = [
  { name: '.restart', short: '.rr', effect: 'Nie powtarza rundy, tylko kasuje cały mecz z serwera. Do powtórki rundy służy .restore.' },
  { name: '.endmatch', short: '.forceend', effect: 'Kończy cały mecz, a wynik trzeba potem wpisać ręcznie.' },
  { name: '.map', effect: 'Zmienia mapę w trakcie rozgrzewki. Mapy ustala veto na stronie.' },
  { name: '.roundknife', short: '.rk', effect: 'Włącza lub wyłącza rundę nożową. O stronach decyduje veto.' },
  { name: '.playout', effect: 'Każe grać wszystkie rundy, nawet gdy ktoś ma już 13.' },
  { name: '.prac', effect: 'Włącza tryb treningowy.' },
];

function Commands({ entries }: { entries: Command[] }) {
  return (
    <dl className="commands">
      {entries.map(({ name, short, effect }) => (
        <div key={name}>
          <dt><code>{name}</code>{short && <> lub <code>{short}</code></>}</dt>
          <dd>{effect}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CommandsPage() {
  useTitle('Komendy na serwerze');
  return (
    <article className="prose">
      <h1>Komendy na serwerze</h1>
      <p>Ściąga dla organizatorów i sędziów. Komendy wpisuje się na czacie w grze. Pauzę, cofnięcie rundy, start i wiadomość masz też jako przyciski przy meczu na stronie. Przyciski działają bez uprawnień na serwerze.</p>

      <h2>Komendy sędziego</h2>
      <Commands entries={REFEREE} />

      <h3>Jak powtórzyć rundę</h3>
      <ol>
        <li>Wpisz <code>.fp</code>, żeby zatrzymać mecz.</li>
        <li>Dodaj punkty obu drużyn sprzed tej rundy. Przy 7:4 to 11.</li>
        <li>Wpisz <code>.restore 11</code>. Runda zacznie się od nowa przy 7:4, z tymi samymi pieniędzmi i bronią. <code>.restore 0</code> cofa do początku mapy.</li>
        <li>Gdy obie drużyny są gotowe, wpisz <code>.fup</code>.</li>
      </ol>

      <h2>Komendy graczy</h2>
      <p>Działają dla każdego w składzie, bez uprawnień.</p>
      <Commands entries={PLAYERS} />

      <h2>Tego nie używaj w meczu turniejowym</h2>
      <Commands entries={DANGEROUS} />
      <p>Jeśli ktoś skasował mecz przez <code>.restart</code>, kliknij przy meczu „Zakończ na serwerze”, a potem wczytaj go jeszcze raz.</p>

      <h2>Jak dać sędziemu uprawnienia</h2>
      <p>Rola na stronie wpuszcza sędziego na serwer jako widza, ale nie daje mu komend. Robi to raz osoba, która ma dostęp do plików serwera:</p>
      <ol>
        <li>Otwórz plik <code>csgo/cfg/MatchZy/admins.json</code>.</li>
        <li>Wpisz SteamID64 każdego sędziego i jego uprawnienia:
          <pre>{`{
  "76561198000000001": "@css/config,@css/chat",
  "76561198000000002": "@css/config,@css/chat"
}`}</pre>
          Podmień numery na prawdziwe. SteamID64 to 17 cyfr na końcu linku do Steama w profilu gracza na tej stronie.
        </li>
        <li>Wpisz w konsoli serwera <code>reload_admins</code> albo uruchom serwer ponownie.</li>
      </ol>
      <p>Nie zostawiaj uprawnień pustych (<code>""</code>). Taka osoba dostaje pełną władzę nad serwerem, razem z <code>.rcon</code>, czyli dowolną komendą konsoli.</p>
    </article>
  );
}
