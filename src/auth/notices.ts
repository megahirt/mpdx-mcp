import { decodeJwtExp } from './jwt.js';

export const TOKEN_PAGE = 'https://mpdx.org/api/auth/session';
export const MPDX_HOME = 'https://mpdx.org';
/**
 * Where the extension's settings are in Claude Desktop. The link opens Claude's Settings (checked in Desktop;
 * no link opens the Plugins tab itself), so the rest of the path is spelled out.
 */
export const SETTINGS_HINT = '[Claude Settings](claude://claude.ai/settings/extensions) → **Plugins** → **MPDX for Claude** (under Connectors)';
const WARN_WITHIN_MS = 3 * 86_400_000;

export type TokenProblem = 'missing' | 'expired' | 'rejected';

const day = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** The message Claude shows when the extension can't use the token: what happened, then four steps with links. */
export function refreshSteps(kind: TokenProblem, expiredOn?: Date | null): string {
  const heading =
    kind === 'expired'
      ? `**Your MPDX token has expired**${expiredOn ? ` (on ${day(expiredOn)})` : ''}. To keep going:`
      : kind === 'missing'
        ? "**MPDX isn't connected yet.** To connect it:"
        : "**MPDX didn't accept your token.** To fix it:";
  return [
    heading,
    `1. Make sure you're logged in at [mpdx.org](${MPDX_HOME}), then open **[the MPDX token page](${TOKEN_PAGE})**.`,
    '2. Select everything on that page and copy it.',
    `3. Open ${SETTINGS_HINT}, paste it into **MPDX token**, and save.`,
    '4. Ask me again.',
  ].join('\n');
}

/** A one-line heads-up when the token expires within 3 days; null otherwise. */
export function expiryWarning(token: string | null, now: Date = new Date()): string | null {
  const exp = token ? decodeJwtExp(token) : null;
  if (!exp) return null;
  const left = exp.getTime() - now.getTime();
  if (left <= 0 || left > WARN_WITHIN_MS) return null;
  return `Your MPDX token expires on ${day(exp)}. [Get a new one](${TOKEN_PAGE}) and paste it in ${SETTINGS_HINT} to avoid interruption.`;
}
