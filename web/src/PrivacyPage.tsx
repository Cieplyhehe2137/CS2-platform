import { Link } from 'react-router-dom';
import { OPERATOR } from './operator.ts';
import { useTitle } from './useTitle.ts';

function Detail({ of, missing }: { of: keyof typeof OPERATOR; missing: string }) {
  return OPERATOR[of] ?? <strong className="error">[DO UZUPEŁNIENIA: {missing}]</strong>;
}

export function PrivacyPage() {
  useTitle('Polityka prywatności');
  const email = <Detail of="email" missing="adres e-mail" />;
  return (
    <article className="prose">
      <h1>Polityka prywatności</h1>
      <h2>Kto odpowiada za dane</h2>
      <p>Administratorem danych jest <Detail of="name" missing="administrator i adres" />. Kontakt: {email}.</p>

      <h2>Jakie dane zapisujemy</h2>
      <ul>
        <li><strong>Ze Steama:</strong> SteamID, nick i adres avatara. Nie dostajemy Twojego hasła ani adresu e-mail.</li>
        <li><strong>Z gry w turniejach:</strong> drużyny, role, składy, zgłoszone wyniki, uwagi w sporach, wezwania sędziego i historię decyzji, w tym wiadomości sędziego na czat gry.</li>
        <li><strong>Od Ciebie:</strong> nazwę, tag i logo drużyny, a od organizatora także opis i obrazek turnieju oraz podpisy zaproszeń. Także treść zgłoszeń do administratora i prośby o rolę organizatora.</li>
        <li><strong>Od administracji:</strong> role organizatora, współorganizatora i sędziego (rola w turnieju jest publiczna) oraz bany: SteamID, powód i termin końca. Ban może też objąć osobę, która nie ma tu konta. Zapisujemy też historię decyzji administratora.</li>
        <li><strong>Powiadomienia:</strong> co się wydarzyło w Twoich turniejach i czy to już przeczytane. Widzisz je tylko Ty.</li>
        <li><strong>Technicznie:</strong> datę założenia konta i skrót identyfikatora sesji. Wybór jasnego lub ciemnego motywu zostaje tylko w Twojej przeglądarce. Serwer hostingu może też zapisywać adresy IP w swoich logach.</li>
      </ul>

      <h2>Co widzą inni</h2>
      <p>Każdy, także bez logowania, widzi Twój nick, avatar, link do profilu Steam, drużyny, składy i wyniki meczów. Z nich powstaje Twój profil na stronie i miejsce w rankingach. W czasie bana nie ma Cię w rankingach graczy. Uwagi w sporach i treść wezwań sędziego widzą tylko kapitanowie obu drużyn, organizatorzy i sędziowie turnieju. Historię zmian widzą organizatorzy i sędziowie. Informację, że gracz ma bana, zobaczy też kapitan zgłaszający go do turnieju, ale powód zna tylko gracz i administrator strony. Zgłoszenia i prośby o rolę organizatora razem z nickiem autora widzi tylko administrator.</p>

      <h2>Po co i na jakiej podstawie</h2>
      <ul>
        <li>Żeby prowadzić konto, drużyny i turnieje, do których się zgłaszasz (art. 6 ust. 1 lit. b RODO).</li>
        <li>Żeby rozstrzygać spory, chronić stronę i zachować wyniki rozegranych turniejów (art. 6 ust. 1 lit. f RODO, czyli nasz uzasadniony interes).</li>
      </ul>
      <p>Podanie danych jest dobrowolne, ale bez nich nie da się zagrać. Nie profilujemy graczy, nie wyświetlamy reklam i nie sprzedajemy danych.</p>

      <h2>Kto jeszcze ma do nich dostęp</h2>
      <ul>
        <li>Hosting: <Detail of="hosting" missing="nazwa firmy hostingowej" />.</li>
        <li>Serwer CS2, na którym grasz mecz: dostaje od nas SteamID graczy obu drużyn, organizatorów i sędziów, żeby wpuścić właściwe osoby. Odsyła nam wynik i statystyki graczy (np. zabójstwa, śmierci i obrażenia), które pokazujemy publicznie.</li>
        <li>Discord: jeśli organizator podłączy swój kanał, wysyłamy tam nazwy drużyn, pary, terminy, wyniki i ogłoszenia. Nie wysyłamy nicków ani SteamID graczy.</li>
        <li>Valve (Steam): logowanie odbywa się na stronie Steam, a avatary wczytują się z jego serwerów. Valve dostaje wtedy Twój adres IP. To firma z USA, z <a href="https://store.steampowered.com/privacy_agreement/" target="_blank" rel="noreferrer">własną polityką prywatności</a>.</li>
      </ul>

      <h2>Jak długo</h2>
      <p>Dane konta trzymamy, dopóki go nie usuniesz. Ban trzymamy, dopóki obowiązuje. Treść zgłoszenia i prośby o rolę organizatora znika, gdy administrator podejmie decyzję. Powiadomienia kasujemy po 30 dniach. Sesja wygasa po 30 dniach. Kopie zapasowe bazy znikają po czasie: <Detail of="backups" missing="okres trzymania kopii" />.</p>

      <h2 id="usuniecie">Usunięcie konta</h2>
      <p>Konto usuniesz samodzielnie na <Link to="/konto">stronie konta</Link>. Kasujemy wtedy SteamID, nick, avatar, sesje, członkostwo w drużynach i treść Twoich uwag w sporach, wezwań sędziego, zgłoszeń i prośby o rolę organizatora. Treść wezwania znika też od razu po jego zamknięciu. W rozegranych turniejach zostaje „Usunięty gracz” z samymi liczbami w statystykach, żeby składy i wyniki innych pozostały czytelne. Nazwa i logo drużyny, która w nich grała, też zostają. Jeśli masz bana, do jego końca zostają też Twój SteamID i powód, żeby usunięcie konta nie zdejmowało kary.</p>

      <h2>Twoje prawa</h2>
      <p>Możesz zażądać dostępu do danych i ich kopii, sprostowania, usunięcia, ograniczenia przetwarzania lub przeniesienia, a także wnieść sprzeciw. Napisz na {email}. Możesz też złożyć skargę do Prezesa Urzędu Ochrony Danych Osobowych.</p>

      <h2>Ciasteczka</h2>
      <p>Używamy tylko dwóch, oba niezbędne do logowania: <code>session</code> (do 30 dni) i <code>steam_login</code> (do 10 minut). Nie ma tu ciasteczek reklamowych ani analitycznych.</p>
    </article>
  );
}
