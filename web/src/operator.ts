const { VITE_OPERATOR_NAME, VITE_OPERATOR_EMAIL, VITE_OPERATOR_HOSTING, VITE_OPERATOR_BACKUPS } = import.meta.env;

/** Dane do polityki prywatności. Biorą się z `.env` przy budowaniu, żeby nie leżały w publicznym repozytorium. */
export const OPERATOR: Record<'name' | 'email' | 'hosting' | 'backups', string | null> = {
  name: VITE_OPERATOR_NAME || null,
  email: VITE_OPERATOR_EMAIL || null,
  hosting: VITE_OPERATOR_HOSTING || null,
  backups: VITE_OPERATOR_BACKUPS || null,
};
