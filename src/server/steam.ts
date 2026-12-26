/** Logowanie przez Steam (OpenID 2.0). Klucz API jest potrzebny tylko do nicku i avatara. */
const ENDPOINT = 'https://steamcommunity.com/openid/login';
const OPENID = 'http://specs.openid.net/auth/2.0';
const TIMEOUT_MS = 10_000;

export function steamLoginUrl(origin: string, returnTo: string): string {
  return `${ENDPOINT}?${new URLSearchParams({
    'openid.ns': OPENID,
    'openid.mode': 'checkid_setup',
    'openid.return_to': returnTo,
    'openid.realm': origin,
    'openid.identity': `${OPENID}/identifier_select`,
    'openid.claimed_id': `${OPENID}/identifier_select`,
  })}`;
}

/** SteamID64 albo null, gdy odpowiedź nie pochodzi od Steama lub nie była dla nas. */
export async function verifySteamLogin(
  query: URLSearchParams,
  returnTo: string,
  fetchFn: typeof fetch,
): Promise<string | null> {
  const get = (name: string) => {
    const values = query.getAll(`openid.${name}`);
    return values.length === 1 ? values[0]! : null;
  };
  const claimed = get('claimed_id');
  const steamId = claimed?.match(/^https:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/)?.[1];
  const signed = new Set(get('signed')?.split(','));
  const required = ['op_endpoint', 'claimed_id', 'identity', 'return_to', 'response_nonce'];
  if (
    !steamId
    || get('ns') !== OPENID
    || get('mode') !== 'id_res'
    || get('op_endpoint') !== ENDPOINT
    || get('identity') !== claimed
    || get('return_to') !== returnTo
    || !required.every((name) => signed.has(name))
  ) return null;

  const body = new URLSearchParams([...query].filter(([name]) => name.startsWith('openid.')));
  body.set('openid.mode', 'check_authentication');
  const response = await fetchFn(ENDPOINT, {
    method: 'POST',
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const valid = response.ok && (await response.text()).split('\n').includes('is_valid:true');
  return valid ? steamId : null;
}

export interface SteamProfile {
  nick: string;
  avatar: string | null;
}

/** Null, gdy nie ma klucza lub Steam nie odpowiada: to nie powód, by odmówić logowania. */
export async function fetchSteamProfile(
  steamId: string,
  apiKey: string | null,
  fetchFn: typeof fetch,
): Promise<SteamProfile | null> {
  if (!apiKey) return null;
  try {
    const params = new URLSearchParams({ key: apiKey, steamids: steamId });
    const response = await fetchFn(
      `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?${params}`,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json() as {
      response?: { players?: { personaname?: string; avatarfull?: string }[] };
    };
    const player = data.response?.players?.[0];
    if (!player?.personaname) return null;
    return { nick: player.personaname.slice(0, 64), avatar: player.avatarfull ?? null };
  } catch (error) {
    // Bez samego błędu sieci: jego treść może zawierać adres z kluczem.
    console.error('Steam: nie udało się pobrać profilu', error instanceof Error ? error.name : '');
    return null;
  }
}
