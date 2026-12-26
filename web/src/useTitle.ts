import { useEffect } from 'react';

const SITE = 'Do Trzynastu';

/** Tytuł karty przeglądarki; bez argumentu sama nazwa strony. */
export function useTitle(title?: string) {
  useEffect(() => {
    document.title = title ? `${title} - ${SITE}` : SITE;
    return () => { document.title = SITE; };
  }, [title]);
}
