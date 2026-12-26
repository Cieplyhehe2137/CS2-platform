import { createContext, useContext } from 'react';
import type { Session } from '../../src/shared/api.ts';

interface SessionValue extends Session {
  refresh: () => Promise<void>;
}

export const SessionContext = createContext<SessionValue | null>(null);
export const useSession = () => useContext(SessionContext)!;

export function Avatar({ src, name, large = false }: { src: string | null; name: string; large?: boolean }) {
  const className = large ? 'avatar large' : 'avatar';
  return src
    ? <img className={className} src={src} alt="" />
    : <span className={className} aria-hidden>{name.slice(0, 2).toUpperCase()}</span>;
}
