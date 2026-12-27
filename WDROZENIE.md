# Wdrożenie na Plesk

Strona i API to jedna aplikacja Node. Na serwer trafia gotowa paczka, więc nic się tam nie buduje.
Nazwy przycisków w Plesku mogą się trochę różnić.

## 1. Paczka (na swoim komputerze)

1. Wpisz w lokalnym `.env` cztery linie `VITE_OPERATOR_...` (wzór w `.env.example`). To dane do polityki
   prywatności i będą publiczne. Do krótkiej próby możesz je pominąć.
2. Uruchom `npm run release`. Powstanie `dist/do-trzynastu-<commit>.zip`.

## 2. Domena i baza (Plesk)

1. Dodaj domenę albo subdomenę i włącz dla niej certyfikat Let's Encrypt z przekierowaniem na HTTPS.
2. Bazy danych: utwórz **nową** bazę i osobnego użytkownika tylko do niej. Hasło z samych liter i cyfr
   (np. 32 znaki), bo w `DATABASE_URL` znaki specjalne trzeba kodować.

## 3. Pliki (Plesk)

1. W Menedżerze plików utwórz katalog aplikacji, np. `dotrzynastu`, **obok** `httpdocs`, a nie w środku.
2. Wgraj do niego paczkę i ją rozpakuj. W katalogu mają leżeć `src`, `dist`, `migrations` i `package.json`.
3. Utwórz tam plik `.env`:

```
APP_URL=https://twoja-domena
DATABASE_URL=mysql://uzytkownik:haslo@127.0.0.1:3306/baza
STEAM_API_KEY=klucz ze steamcommunity.com/dev/apikey
```

`APP_URL` to dokładny adres z przeglądarki. Nie dodawaj `DEV_LOGIN` ani `TEST_DATABASE_URL`.

## 4. Aplikacja Node (Plesk, sekcja Node.js)

| Pole | Wartość |
|---|---|
| Wersja Node | 24 |
| Tryb aplikacji | production |
| Katalog aplikacji | `/dotrzynastu` |
| Katalog dokumentów | `/dotrzynastu/dist/web` |
| Plik startowy | `src/server/main.ts` |

**Katalog dokumentów musi kończyć się na `dist/web`.** Inaczej każdy pobierze `.env` z hasłem do bazy.

Potem po kolei:

1. NPM install.
2. Uruchom skrypt `migrate`.
3. Restart aplikacji.
4. Uruchom skrypt `check`. Ma nie pokazać żadnego błędu. Sprawdza bazę, Steam, Discorda, adres strony
   i to, czy `.env` nie jest publiczny.
5. Żeby sprawdzić, czy hosting wypuszcza połączenia do serwerów CS2: skrypt `check` z argumentem
   `adres:port` włączonego serwera. Bez własnego serwera użyj `portquiz.net:27015` (publiczny serwer do testu portów).

## 5. Pierwsze wejście

1. Zaloguj się na stronie przez Steam.
2. Uruchom skrypt `admin` z argumentem: Twój SteamID64 (17 cyfr). Odśwież stronę, w menu pojawi się „Administracja”.
3. Zaplanowane zadania: co 5 minut pobierz adres `https://twoja-domena/api/session`. Bez tego hosting może
   uśpić stronę i przypomnienia o meczach się spóźnią.
4. Kopie zapasowe: włącz codzienną kopię z bazą i odtwórz ją raz na próbę do pustej bazy.
5. Dalej: [PIERWSZY-TURNIEJ.md](PIERWSZY-TURNIEJ.md).

## Aktualizacja

1. `npm run release` u siebie i eksport bazy w Plesku.
2. Rozpakuj nową paczkę na starą (nadpisz pliki, nie kasuj katalogu: jest w nim `.env`).
3. NPM install, skrypt `migrate`, restart, skrypt `check`.

Restart w trakcie turnieju niczego nie gubi, ale nie rób go podczas meczu na serwerze CS2:
zdarzenia z tych kilku sekund przepadną, bo MatchZy ich nie ponawia.

**Powrót do starej wersji:** rozpakuj poprzednią paczkę i zrestartuj. Jeśli nowa wersja miała migrację,
odtwórz też kopię bazy sprzed aktualizacji.

## Gdy coś nie działa

- **Błąd aplikacji zaraz po starcie:** uruchom `check`; najczęściej to `.env`.
- **Logowanie przez Steam kończy się 403:** zwykle blokuje je zapora aplikacji (ModSecurity) przez adresy
  w parametrach. Poproś hosting o wyłączenie konkretnej reguły z logu dla tej domeny.
- **„Żądanie z obcej strony”:** `APP_URL` różni się od adresu w przeglądarce (np. `www`).
- **Zmiana w `.env` nie działa:** zrestartuj aplikację.
