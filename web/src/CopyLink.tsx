import { useState } from 'react';

/** Link z przyciskiem kopiowania; gdy przeglądarka nie pozwoli, zostaje zaznaczenie ręczne. */
export function CopyLink({ url, label }: { url: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setState('copied');
      setTimeout(() => setState('idle'), 2000);
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      <input readOnly aria-label={label} value={url} onFocus={(e) => e.target.select()} />
      <button type="button" onClick={copy}>{state === 'copied' ? 'Skopiowano' : 'Kopiuj link'}</button>
      {state === 'failed' && <span className="error small" role="alert">Zaznacz link i skopiuj go ręcznie.</span>}
    </>
  );
}
