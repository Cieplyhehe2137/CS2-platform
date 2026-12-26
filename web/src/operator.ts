/** Dane do polityki prywatności. Uzupełnij wszystkie przed uruchomieniem publicznej strony. */
export const OPERATOR: Record<'name' | 'email' | 'hosting' | 'backups', string | null> = {
  /** Imię i nazwisko albo firma z adresem. */
  name: null,
  email: null,
  /** Firma, na której serwerze stoi strona i baza. */
  hosting: null,
  /** Jak długo trzymasz kopie bazy, np. "30 dni". */
  backups: null,
};
