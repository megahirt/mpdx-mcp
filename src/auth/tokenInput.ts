export class TokenInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenInputError';
  }
}

const TOKEN = /^[A-Za-z0-9._-]+$/;
const LABELLED = /"?apiToken"?\s*[:=]\s*"?([A-Za-z0-9._-]+)/;
const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;
const PAGE = 'https://mpdx.org/api/auth/session';

/**
 * Accepts what a person pastes: the bare token, the token in quotes, or the whole
 * page copied from https://mpdx.org/api/auth/session. Returns the token.
 */
export function parseTokenInput(raw: string): string {
  let value = raw.trim();
  if (!value) throw new TokenInputError('The MPDX token box is empty.');

  const noToken = () => new TokenInputError(`That page has no token. Log in at https://mpdx.org first, then open ${PAGE} again and copy everything.`);

  if (value.startsWith('{') || value.startsWith('[')) {
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { throw new TokenInputError("That doesn't look like the MPDX token page."); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TokenInputError("That doesn't look like the MPDX token page.");
    }
    const token = (parsed as { user?: { apiToken?: unknown } }).user?.apiToken;
    if (typeof token !== 'string' || !token.trim()) {
      throw noToken();
    }
    value = token.trim();
  }

  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).trim();
  if (TOKEN.test(value)) return value;

  // Browsers' JSON viewers add labels and toolbars when you copy the whole page: find the token in the text.
  const labelled = LABELLED.exec(value)?.[1];
  if (labelled && labelled !== 'null') return labelled;
  const jwt = JWT.exec(value)?.[0];
  if (jwt) return jwt;
  if (/apiToken/.test(value)) throw noToken();
  throw new TokenInputError("That doesn't look like an MPDX token.");
}
