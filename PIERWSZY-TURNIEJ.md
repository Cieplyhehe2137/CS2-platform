# Pierwszy prawdziwy turniej

## Przed wdrożeniem

- [ ] Domena (propozycja: `dotrzynastu.pl`). Logo to `web/public/icon.svg`, a nazwa „Do Trzynastu” jest w `web/index.html`, `web/src/useTitle.ts`,
      `web/src/App.tsx` i `src/server/page.ts`.
- [ ] Serwer z Node 24 i MySQL 8.0, najlepiej osobny od innych projektów. Strona musi mieć HTTPS.
- [ ] Osobna baza i osobny użytkownik MySQL z dostępem tylko do niej.
- [ ] Informacja o danych: strona zapisuje SteamID, nick i avatar oraz pokazuje je publicznie.
      Nie ma jeszcze ani polityki prywatności, ani usuwania konta.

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
- [ ] `npm run organizer -- <Twój SteamID64>`
- [ ] Wklej link do turnieju na Discordzie i sprawdź podgląd.

## Kopia bazy

Przed startem, po każdej rundzie i przed każdą aktualizacją:

```
mysqldump -u uzytkownik -p --single-transaction --no-tablespaces --result-file=kopia.sql baza
```

- [ ] Odtwórz jedną kopię do pustej bazy, zanim zaczniesz: `mysql -u uzytkownik -p pusta_baza < kopia.sql`

## Mały turniej na rozgrzewkę

Zacznij od 4 znajomych drużyn w Single Elimination BO1, zanim ogłosisz większy.

- [ ] Regulamin: termin stawienia się i walkower, pula map i veto, kto zakłada serwer,
      dowód wyniku (zrzut ekranu), kontakt do organizatora. Tego aplikacja nie pilnuje.
- [ ] Każda drużyna ma 5 graczy na stronie, a kapitan wie, gdzie zgłasza się wynik.
- [ ] Przed startem sprawdź składy i rozstawienie. Potem nie da się ich zmienić.

## W dniu turnieju

- Zakładka Panel pokazuje, ile spraw czeka na decyzję.
- Swiss: po ostatnim wyniku sprawdź proponowane pary i opublikuj rundę.
- Zły wynik popraw przed rozpoczęciem następnych meczów. Korekta zmieniająca zwycięzcę
  usuwa późniejszą, nierozpoczętą rundę Swiss. Jeśli mecz zależny już ruszył, trzeba go najpierw zresetować.
- Drużyna nie przyszła na jeden mecz: walkower. Rezygnuje z turnieju: wycofanie.
