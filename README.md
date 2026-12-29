# Do Trzynastu

Gotowe: silnik drabinek, logowanie przez Steam, drużyny, zapisy, mecze, wyniki i spory.
Da się przeprowadzić cały turniej i pokazać go na publicznej stronie.

- `src/engine` - silnik: czyste funkcje bez bazy, sieci i wiedzy o CS2
- `src/server` - API (Express, MySQL 8 lub MariaDB 10.11), `migrations` - schemat bazy
- `src/shared` - typy wspólne dla API i strony
- `web` - strona (React, Vite)

## Uruchomienie lokalne

Wymaga Node 24 oraz MySQL 8.0 albo MariaDB 10.11. Lokalna baza leży poza repo i działa tylko, gdy ją włączysz:

```
C:/Users/lukas/source/mysql-dev/mysql-8.0.44-winx64/bin/mysqld.exe --defaults-file=C:/Users/lukas/source/mysql-dev/my.ini --console
```

Słucha tylko na 127.0.0.1:3307, a `root` nie ma hasła. Nie wystawiaj jej na zewnątrz.

Za pierwszym razem utwórz bazę `tournament_dev` i skopiuj `.env.example` do `.env`. Potem:

```
npm install
npm run migrate
npm run dev:api
npm run dev:web
```

Dwie ostatnie komendy działają równolegle. Strona: http://localhost:5173.

`npm run typecheck` sprawdza typy, a `npm test` uruchamia testy. Testy API za każdym
razem kasują bazę z `TEST_DATABASE_URL`; bez tej zmiennej są pomijane.

Kod ma działać na MySQL i MariaDB, więc po zmianie zapytań lub migracji uruchom testy na obu,
podając inny `TEST_DATABASE_URL`. MariaDB oddaje kolumny JSON jako tekst: czytaj je przez `fromJson`.
Lokalna MariaDB działa na porcie 3308:

```
C:/Users/lukas/source/mysql-dev/mariadb-10.11/mariadb-10.11.19-winx64/bin/mariadbd.exe --defaults-file=C:/Users/lukas/source/mysql-dev/mariadb-10.11/my.ini --console
```

## Powiadomienia

- Zdarzenia zapisują się w `notifications` razem ze zmianą, która je wywołała (`notify.ts`). Na stronie są
  pod dzwonkiem.
- Organizator podłącza w panelu kanał Discorda adresem webhooka. Wiadomości czekają w `discord_outbox`,
  a jedna wysyłka łączy wiele linii. Usunięty webhook odłącza się sam.
- Przypomnienia (mecz lub start za mniej niż godzinę, wynik niepotwierdzony od godziny) i wysyłkę robi co 15 s
  sam serwer (`reminders.ts`). Jeśli hosting usypia stronę bez ruchu, przypomnienia się spóźnią. Pomaga
  zaplanowane zadanie, które co kilka minut otwiera `/api/session`.

## Logowanie i uprawnienia

- Logowanie przez Steam działa bez klucza. `STEAM_API_KEY` dodaje nick i avatar.
- `DEV_LOGIN=1` pozwala zalogować się lokalnie na dowolny nick. Poza localhostem
  serwer z tą opcją nie wystartuje.
- Administratora nadaje tylko `npm run admin -- <SteamID64>` na serwerze. Ta osoba musi się wcześniej
  raz zalogować. Na `/administracja` nadaje i odbiera rolę organizatora oraz banuje.
  `npm run organizer -- <SteamID64>` daje samą rolę organizatora.
- Ban jest przypisany do SteamID, więc przeżywa usunięcie konta. Blokuje zgłoszenie drużyny,
  jej przyjęcie i start turnieju, ale nie przerywa trwającego. Zbanowany nie zmieni też niczego,
  co widzą inni: nazwy, logo, turnieju ani ogłoszeń (`notBanned`).
- Każdy zalogowany może zgłosić drużynę albo turniej administratorowi oraz poprosić o rolę
  organizatora. Sprawy czekają na `/administracja`, a ich treść znika po decyzji. Po odmowie
  poprosić ponownie można po 14 dniach.
- Administrator zmienia nazwę i tag cudzej drużyny, usuwa jej logo i ukrywa turnieje. Ukryty
  turniej widzą tylko jego organizatorzy i administrator, ale nic z niego nie ginie.
  Decyzje administratora są w `moderation_log`.
- Właściciel turnieju dodaje współorganizatorów. Mogą w nim wszystko to, co on, także
  rozstrzygać własne mecze, ale nie usuną turnieju ani nie zmienią tej listy. Nie potrzebują
  roli organizatora na stronie i nie dostają przez to prawa do tworzenia turniejów.
- Organizator dodaje do turnieju sędziów. Sędzia wpisuje wyniki, rozstrzyga spory, cofa veto
  i ustala terminy, ale nie w meczach drużyny, w której gra lub której jest kapitanem.

- Gracz usuwa konto na `/konto` (`src/server/account.ts`). Jeśli grał w turnieju, zostaje pusty
  wiersz „Usunięty gracz” bez SteamID. Nowa tabela lub kolumna z danymi gracza wymaga zmiany
  w tym pliku i w polityce prywatności (`web/src/PrivacyPage.tsx`).

## Turnieje i zapisy

- Turniej zaczyna jako szkic widoczny tylko dla organizatora. Publikacja otwiera zapisy.
- Zapisy są otwarte do `registration_ends_at`. Zamknięcie to skrócenie tego terminu,
  a ponowne otwarcie to jego wydłużenie.
- Zgłoszenie kopiuje skład drużyny. Kapitan może go odświeżyć aż do startu.
- Gracz może być w turnieju tylko w jednej drużynie. Pilnuje tego też klucz w bazie.
- Odrzucenie zgłoszenia zwalnia graczy. Tylko organizator może je potem przywrócić.
- Turniej może być tylko na zaproszenie (`invite_only`). Kapitanowie nie zgłaszają się wtedy
  sami, a termin zapisów nie ma znaczenia.
- Opis, nagrody, planowany koniec i obrazek organizator zmienia w każdej chwili, także po turnieju.
  Obrazek leży w bazie (`tournament_images`) i trafia też do podglądu linku.
- `finished_at` zapisuje się samo po ostatnim wyniku. Strona główna pokazuje trzy ostatnie
  zakończone turnieje, a `/archiwum` wszystkie, ze zwycięzcą wyliczonym ze stanu silnika.
- W każdym opublikowanym turnieju organizator może aż do startu dopisać istniejącą drużynę albo
  utworzyć link z zaproszeniem. Link działa raz i od razu przyjmuje drużynę, także po końcu
  zapisów. Limit miejsc, pełny skład i bany obowiązują tak samo.

## Mecze i wyniki

- `stages.state` przechowuje stan silnika. Nie zmieniaj go ręcznie w bazie.
- Wynik zgłasza jeden kapitan, a drugi potwierdza albo zgłasza spór. Organizator może
  w każdej chwili wpisać wynik, walkower albo korektę.
- Zgłoszenie wyniku oznacza, że mecz ruszył, więc blokuje korekty meczów, od których zależy.
- Zmiana awansujących albo ich kolejności kasuje playoffy, w których nic jeszcze nie zagrano.
  Gdy playoffy już ruszyły, zmiana składu awansujących jest odrzucana, a sama kolejność niczego nie rusza.
- W drabinkach i grupach organizator może po starcie zamieniać drużyny miejscami, dopóki nie
  zaczęły grać (`src/engine/arrange.ts`). W drabince zmieniają się tylko miejsca startowe, bo dalsze
  rundy wynikają z wyników. Terminy zostają przy miejscach, a veto i dane zmienionych meczów znikają.
- Po starcie nie da się zmienić formatu ani drużyn. Skład może awaryjnie zmienić organizator.
- Zasady CS2 (możliwe wyniki, lista map) są w `src/shared/cs2.ts`.
- `audit_log` zapisuje start, rundy, wyniki, spory, resety, wycofania, sędziów i zmiany składu.
  Graczy zapisuje jako numery kont, nigdy z nickiem, żeby usunięcie konta kasowało ślad.

## Veto map

- Organizator wybiera pulę siedmiu map w ustawieniach turnieju albo wyłącza veto.
  Domyślna pula to `ACTIVE_DUTY` w `src/shared/cs2.ts`; zmień ją, gdy zmieni ją Valve.
- Zaczyna drużyna wyżej rozstawiona. BO1: bany 2-3-1, a stronę wybiera ta, która nie
  banowała ostatnia. BO5 (tylko finał): ban, ban i cztery wybory.
  BO3: ban, ban, wybór, wybór, ban, ban. Stronę na wybranej mapie wybiera rywal, a na ostatniej
  decyduje runda nożowa.
- Kapitanowie zgłoszą wynik dopiero po vecie i tylko na jego mapach. Organizator może
  wpisać wynik bez veta, ruszyć się za kapitana, cofnąć ruch albo zacząć veto od nowa.
- Zmiana drużyn w meczu (po korekcie wcześniejszego wyniku) kasuje jego veto.

## Dzień meczowy

- Check-in otwiera się godzinę przed planowanym startem (`CHECK_IN_MINUTES`). Niczego nie blokuje:
  organizator widzi, kto nie potwierdził, i sam decyduje. Zmiana terminu startu kasuje potwierdzenia.
- Termin meczu ustawia organizator albo sędzia, a organizator także całej kolejce naraz. Jeśli
  organizator na to pozwoli (`captain_dates`), kapitanowie umawiają się sami: jeden proponuje, drugi
  przyjmuje albo podaje inny termin. Propozycja jest w `match_rooms` i znika, gdy mecz ruszy,
  zmienią się drużyny albo organizator ustawi termin.
- Gdy obaj kapitanowie klikną „Jesteśmy gotowi", mecz rusza i blokuje korekty wcześniejszych
  meczów, tak jak zgłoszenie wyniku. Wynik można zgłosić także bez tego.
- Dane meczu są w `match_rooms`. Adres i hasło serwera API oddaje tylko graczom obu drużyn
  i sędziom, i tylko do końca meczu. Zmiana drużyn w meczu kasuje cały wiersz.
- Treść wezwania sędziego widzą kapitanowie meczu i sędziowie. Znika po zamknięciu,
  a w `audit_log` zostaje tylko sam fakt.
- Link do transmisji musi być z `https://`; ma go cały turniej i każdy mecz osobno.

## Serwer CS2

Strona wczytuje mecz na serwer gry z pluginem [MatchZy](https://github.com/shobhit-pathak/MatchZy),
wysyła mu polecenia sędziego i sama wpisuje wynik. Działa tylko w turniejach z vetem.

- Sprawdzony zestaw (grudzień 2026): Metamod 2.0.0.1494, CounterStrikeSharp 1.0.381, MatchZy 0.9.3.
  CounterStrikeSharp z paczki MatchZy 0.9.3 wywraca serwer przy starcie mapy, trzeba dograć nowszy.
- Serwer musi mieć `-usercon`, `+rcon_password` i `-allow_round_backup_files`. Bez ostatniej opcji
  gra nie zapisuje rund i cofanie nie działa.
- Dwa kierunki: strona łączy się z konsolą serwera (TCP, port gry), a serwer ze stroną przez HTTPS.
  Hosting strony musi więc wypuszczać połączenia na port serwera.
- `src/server/rcon.ts` to klient konsoli. Poza `DEV_LOGIN` nie łączy się z adresami prywatnymi.
  Protokół nie jest szyfrowany, więc hasło konsoli musi być inne niż wszystkie pozostałe.
- Hasło konsoli leży w `game_servers` otwartym tekstem i API nigdy go nie oddaje.
- Komendy sędziego powstają tylko w `parseCommand` (`src/server/game-server.ts`). Średnik zaczyna w konsoli
  nową komendę, więc tekst na czat przechodzi przez `chatText`.
- Ściąga z komendami na czat gry jest pod `/komendy` (`web/src/CommandsPage.tsx`). Przy nowej wersji MatchZy
  sprawdź, czy się zgadza.
- Każde wczytanie to nowy wiersz w `server_matches`: jego id jest numerem meczu w MatchZy, a token
  wpuszcza serwer tylko do tego jednego meczu. Reset meczu kasuje wiersz, więc spóźnione zdarzenia przepadają.
- Wynik bierzemy ze zdarzeń `round_end` i `map_result`, a nie z `get5_status`, który przy zmianie stron
  potrafi podać go odwrotnie. MatchZy nie ponawia nieudanych zdarzeń.
- Po serii MatchZy czyści serwer dopiero po czasie z `mp_match_restart_delay` (dłużej przy opóźnionym GOTV)
  i nie sprawdza, czy wczytano już nowy mecz. Dlatego strona odmawia wczytania, dopóki serwer nie skończy.
- W meczu próbnym z botami nie cofaj rundy przez zmianę stron. Ludzie wracają wtedy na właściwą stronę,
  a boty zostają na nowej, więc robi się np. 6 na 4.
- Strona wpisuje wynik sama tylko wtedy, gdy jest pełny i możliwy, a mecz nie ma otwartego sporu.
  W innym wypadku robi to sędzia.

## Statystyki

Biorą się tylko z meczów na serwerze CS2. Wynik wpisany ręcznie nie ma skąd ich wziąć.

- MatchZy podaje je w `round_end`, jako sumę od początku mapy. W `map_result` lista graczy jest zawsze pusta.
  Boty nie trafiają na listę, więc mecz z botami nie ma statystyk.
- `map_stats.rounds` trzyma stan po każdej rundzie, żeby cofnięcie mapy cofnęło też statystyki.
  `map_stats.players` to gotowa suma, z której czytają strony.
- Kto wyszedł z serwera, znika z następnych zdarzeń. Zostaje mu ostatni znany stan i liczba rund, na których był.
- Do rankingu wchodzą tylko zakończone mecze i tylko mapy, których wynik zgadza się z oficjalnym.
  Gdy sędzia poprawi wynik mapy, jej statystyki przestają się liczyć.
- Rating to publiczny wzór HLTV 1.0 (`src/shared/stats.ts`). Nowszych wersji nie da się policzyć:
  ich wzory nie są jawne, a MatchZy 0.9.3 nie liczy KAST ani pierwszych zabójstw.

## Profile i rankingi

- Nic nie jest tu zapisywane: miejsca, bilans i punkty wynikają ze stanów turniejów (`outcomes.ts`). Proces pamięta
  wynik turnieju, dopóki nie zmieni się suma kontrolna jego danych w bazie, więc korekta działa od razu.
- Miejsca liczy `src/engine/placement.ts`, a punkty `src/shared/ranking.ts`. Zasady widać na `/ranking`,
  a zmiana wzoru przelicza też stare turnieje.
- Punkty gracza zależą od głównego składu na koniec turnieju. Rezerwowy ich nie dostaje, nawet gdy zagrał,
  bo bez serwera CS2 strona o tym nie wie.
- Ukryty turniej nie liczy się nigdzie. Administrator może też wyłączyć turniej z samego rankingu (`ranked`).

## Wygląd

- Kolory biorą się ze stron w CS2: niebieski CT i złoty T, na początku `web/src/styles.css`. Złoto znaczy
  „zrób coś”, niebieski „jesteś tutaj”, a czerwień jest tylko dla meczu na żywo. W meczu pierwsza drużyna
  jest niebieska, druga złota.
- Tytuły i wyniki pisze Big Shoulders, resztę Archivo. Obie czcionki są w paczce, bez zewnętrznych serwerów.
- Pasek rund do trzynastu (`HalfMap.tsx`, `Pips.tsx`) to znak strony.
- Ciemny motyw jest domyślny, jasny włącza przełącznik w nagłówku (`data-theme` na `<html>`).

## Strona turnieju

- Zakładki mają własne adresy, np. `/turnieje/<slug>/drabinka`. `/mecze?druzyna=<id>` pokazuje
  mecze jednej drużyny (id zgłoszenia).
- `/mecze?widok=kalendarz&dzien=2027-01-02` to kalendarz. Dni i godziny są w strefie czasowej
  przeglądarki, więc ten sam mecz może u kogoś wypaść innego dnia.
- Otwarta strona odświeża się co 20 sekund, dopóki turniej się nie skończy.
- Podgląd linku (tytuł i opis, np. na Discordzie) wstawia serwer w `src/server/page.ts`,
  więc działa po `npm run build` i `npm start`, a nie na serwerze Vite.

## Na serwerze

Kroki dla Pleska: [WDROZENIE.md](WDROZENIE.md). `npm run release` robi paczkę do wgrania, a `npm run check`
sprawdza na serwerze bazę, Steam, Discorda i adres strony. Serwer podaje stronę i API spod jednego
adresu, a `APP_URL` musi być dokładnie tym adresem.
Lista kroków do prawdziwego turnieju: [PIERWSZY-TURNIEJ.md](PIERWSZY-TURNIEJ.md).

## Próba generalna

`npm run build`, potem `npm run rehearsal`. Skrypt uruchamia zbudowaną stronę i przez HTTP
rozgrywa turniej 16 fikcyjnych drużyn: zapisy, spory, walkower, korektę, wycofanie, restart
serwera i playoffy. Działa tylko na lokalnym MySQL i za każdym razem kasuje bazę
`tournament_rehearsal`. Z `-- --keep` zostawia stronę włączoną do obejrzenia.

## Jak działa silnik

Stan etapu to zwykły JSON: rozstawienie, opublikowane pary, wyniki i wycofania.
Drabinka, tabela i walkowery z wycofań są z niego wyliczane, więc nie mogą się
z nim rozjechać. Każda operacja zwraca nowy stan albo rzuca `EngineError` z kodem.

- **Single Elimination:** 4-64 drużyn, wolne losy dla najwyżej rozstawionych,
  opcjonalny mecz o trzecie miejsce.
- **Double Elimination:** 4-64 drużyn, drabinka wygranych (`r1m1`), przegranych (`l1m1`) i `final`.
  Wielki finał to jeden mecz bez przewagi. Przegrani każdej rundy spadają do innej części
  (`dropOrder`), żeby jak najpóźniej trafić na znanego rywala. Mecz, na który przez wolne losy nikt nie trafi, nie istnieje.
- **Swiss:** 16 drużyn (do 3 wygranych lub porażek) albo 8 (do 2).
  `proposeSwissRound` proponuje pary, `publishSwissRound` je zatwierdza.
- **Grupy:** 1-16 grup po 3-16 drużyn, każdy z każdym, podział wężykiem z rozstawienia.
  Przy równej liczbie wygranych decydują kolejno: mecze między remisującymi, różnica map,
  różnica rund i rozstawienie. Walkower to wygrana bez straty mapy i bez wpływu na rundy.
- **Grupy z drabinką:** Single albo Double Elimination w każdej grupie, grane tylko do wyłonienia awansujących
  (`planOf`). Cztery drużyny i dwa awanse to GSL, osiem i trzy to grupy IEM, a jedna duża grupa to kwalifikacje.
  Mecze: `g1r1m1` (wygrani), `g1l1m1` (przegrani), `g1final`.
- **Kolejne fazy:** turniej ma od 1 do 4 faz, np. grupy, Swiss i playoffy, a drabinka może być tylko
  ostatnia. W późniejszej fazie mogą dojść najwyżej rozstawione drużyny (`joining`), jak na Majorach.
  Układy znanych turniejów są w `src/shared/presets.ts`. `createNextStage` bierze awansujących z poprzedniej. Drużyny z jednej grupy trafiają
  na siebie jak najpóźniej, zależnie od formatu następnej fazy (`groupQualifiers`).

## Zasady, o których trzeba pamiętać

- Korekta zmieniająca zwycięzcę jest odrzucana (`DEPENDENT_STARTED`), gdy mecz
  zależny już ruszył. `matchIds` wskazuje, co trzeba najpierw zresetować.
- W Swiss taka korekta **usuwa** późniejsze, nierozpoczęte rundy. Trzeba je
  ułożyć od nowa.
- Gdy wycofały się obie drużyny, mecz przegrywa ta, która zrobiła to pierwsza.
- Silnik nie blokuje korekty w fazie, po której ruszyła już następna. Przed zapisem
  warstwa wyżej musi sprawdzić `matchesQualifier` (robi to `saveState`).
- Wynik mapy musi być rozstrzygnięty. Zasady CS2 sprawdza API, nie silnik.
