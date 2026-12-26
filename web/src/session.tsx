import { createContext, useContext } from 'react';
import type { CSSProperties } from 'react';
import type { Session } from '../../src/shared/api.ts';

interface SessionValue extends Session {
  refresh: () => Promise<void>;
}

export const SessionContext = createContext<SessionValue | null>(null);
export const useSession = () => useContext(SessionContext)!;

/** Stały kolor dla danej nazwy, żeby drużyny bez logo też się od siebie różniły. */
const hue = (name: string) => [...name].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 9973, 7) * 137 % 360;

export function Avatar({ src, name, size }: { src: string | null; name: string; size?: 'small' | 'large' }) {
  const className = `avatar${size === 'large' ? ' large' : size === 'small' ? ' small-avatar' : ''}`;
  return src
    ? <img className={className} src={src} alt="" />
    : <span className={className} style={{ '--hue': hue(name) } as CSSProperties} aria-hidden>{name.slice(0, 3).toUpperCase()}</span>;
}
