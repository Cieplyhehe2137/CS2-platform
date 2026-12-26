# Pierwszy prawdziwy turniej

## Przed wdrożeniem

- [ ] Domena (propozycja: `dotrzynastu.pl`). Logo to `web/public/icon.svg`, a nazwa „Do Trzynastu” jest w `web/index.html`, `web/src/useTitle.ts`,
      `web/src/App.tsx` i `src/server/page.ts`.
- [ ] Serwer z Node 24 oraz MySQL 8.0 albo MariaDB 10.11, najlepiej osobny od innych projektów. Strona musi mieć HTTPS.
- [ ] Osobna baza i osobny użytkownik MySQL z dostępem tylko do niej.
- [ ] Uzupełnij `web/src/operator.ts` (administrator, e-mail, hosting, czas trzymania kopii).
      Do tego czasu `/prywatnosc` pokazuje w tych miejscach czerwone luki. Przeczytaj całą
      politykę i sprawdź, czy zgadza się z tym, co robisz.

## Wdrożenie

Zmienne środowiskowe na serwerze. Nie ustawiaj tam `DEV_LOGIN` ani `TEST_DATABASE_URL`:

```
NODE_ENV=production
APP_URL=https://twoja-domena
PORT=3001
DATABASE_URL=mysql://uzytkownik:haslo@127.0.0.1:3306/baza
STEAM_API_KEY=klucz ze steamcommunity.com/dev/apikey
```

```
npm ci
npm run build
npm run migrate
npm start
```

Proces ma się sam podnosić po awarii i restarcie serwera (Plesk, systemd albo pm2).
Restart w trakcie turnieju niczego nie gubi.

- [ ] Zaloguj się przez Steam prawdziwym kontem. Tego nie sprawdza żaden test ani próba.
- [ ] `npm run admin -- <Twój SteamID64>`; innych organizatorów dodasz potem na `/administracja`
- [ ] Wklej link do turnieju na Discordzie i sprawdź podgląd.

## Kopia bazy

Przed startem, po każdej rundzie i przed każdą aktualizacją:

```
mysqldump -u uzytkownik -p --single-transaction --no-tablespaces --result-file=kopia.sql baza
```

- [ ] Odtwórz jedną kopię do pustej bazy, zanim zaczniesz: `mysql -u uzytkownik -p pusta_baza < kopia.sql`

Kopia zawiera też konta usunięte po jej zrobieniu. Po odtworzeniu bazy usuń je ponownie.

## Mały turniej na rozgrzewkę

Zacznij od 4 znajomych drużyn w Single Elimination BO1, zanim ogłosisz większy.

- [ ] Regulamin: termin stawienia się i walkower, do kiedy zrobić veto, kto zakłada serwer,
      dowód wyniku (zrzut ekranu), kontakt do organizatora. Tego aplikacja nie pilnuje.
- [ ] Pula map w ustawieniach turnieju zgadza się z aktualną pulą Valve.
- [ ] Każda drużyna ma 5 graczy na stronie, a kapitan wie, gdzie zgłasza się wynik.
- [ ] Przed startem sprawdź składy i rozstawienie. Potem zmienisz tylko
      skład, awaryjnie, w panelu turnieju.
- [ ] Co najmniej jeden sędzia, który nie gra, jeśli Ty grasz w turnieju.

## W dniu turnieju

- Godzinę przed startem kapitanowie potwierdzają obecność. Przed startem sprawdź w Panelu, kogo brakuje.
- Z własnym serwerem CS2: dodaj go w Panelu, w „Serwery CS2", a po vecie kliknij przy meczu „Wczytaj mecz na serwer".
  Wymagania serwera są w README. Przed turniejem rozegraj na nim jeden próbny mecz z żywymi graczami.
  Po nim sprawdź też statystyki przy meczu, bo z botami się nie pojawią.
- Bez takiego serwera wpisz adres i hasło w meczu, w „Serwer i transmisja". Zobaczą je tylko gracze tego meczu.
- Zakładka Panel pokazuje, ile spraw czeka na decyzję. Wezwania sędziego są na samej górze.
- Swiss: po ostatnim wyniku sprawdź proponowane pary i opublikuj rundę.
- Zły wynik popraw przed rozpoczęciem następnych meczów. Korekta zmieniająca zwycięzcę
  usuwa późniejszą, nierozpoczętą rundę Swiss. Jeśli mecz zależny już ruszył, trzeba go najpierw zresetować.
- Drużyna nie przyszła na jeden mecz: walkower. Rezygnuje z turnieju: wycofanie.
