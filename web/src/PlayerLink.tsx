import { Link } from 'react-router-dom';
import { DELETED_NICK } from '../../src/shared/api.ts';

/** Nick z linkiem do profilu; po usunięciu konta profilu już nie ma. */
export const PlayerLink = ({ id, nick }: { id: number; nick: string }) =>
  (nick === DELETED_NICK ? <>{nick}</> : <Link className="nick" to={`/gracze/${id}`}>{nick}</Link>);
