export class TokenInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenInputError';
  }
}

const TOKEN = /^[A-Za-z0-9._-]+$/;
const PAGE = 'https://mpdx.org/api/auth/session';

/**
 * Accepts what a person pastes: the bare token, the token in quotes, or the whole
 * page copied from https://mpdx.org/api/auth/session. Returns the token.
 */
export function parseTokenInput(raw: string): string {
  let value = raw.trim();
  if (!value) throw new TokenInputError('The MPDX token box is empty.');

  if (value.startsWith('{') || value.startsWith('[')) {
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { throw new TokenInputError("That doesn't look like the MPDX token page."); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TokenInputError("That doesn't look like the MPDX token page.");
    }
    const token = (parsed as { user?: { apiToken?: unknown } }).user?.apiToken;
    if (typeof token !== 'string' || !token.trim()) {
      throw new TokenInputError(`That page has no token. Log in at https://mpdx.org first, then open ${PAGE} again and copy everything.`);
    }
    value = token.trim();
  }

  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).trim();
  if (!TOKEN.test(value)) throw new TokenInputError("That doesn't look like an MPDX token.");
  return value;
}
