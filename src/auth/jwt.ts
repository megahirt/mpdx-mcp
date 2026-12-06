/** Read a JWT's `exp` claim without verifying the signature. */
export function decodeJwtExp(token: string): Date | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload?.exp === 'number' ? new Date(payload.exp * 1000) : null;
  } catch {
    return null;
  }
}

/** True when the token's exp is at or before `now`. Unknown expiry counts as not expired. */
export function isExpired(token: string, now: Date = new Date()): boolean {
  const exp = decodeJwtExp(token);
  return exp !== null && exp.getTime() <= now.getTime();
}
