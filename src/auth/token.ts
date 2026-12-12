import { AuthError } from '../api/client.js';
import { isExtension } from '../runtime.js';
import { getToken as keychainGetToken } from './keychain.js';
import { parseTokenInput, TokenInputError } from './tokenInput.js';

export interface TokenSources {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  keychain?: () => Promise<string | null>;
}

/**
 * Finds the MPDX token: the extension's settings box (MPDX_TOKEN) first, then, on macOS
 * outside the extension, the Keychain. Null when there is none.
 */
export async function readToken({ env = process.env, platform = process.platform, keychain = () => keychainGetToken() }: TokenSources = {}): Promise<string | null> {
  const raw = env.MPDX_TOKEN;
  if (raw && raw.trim() && !raw.includes('${')) {
    try {
      return parseTokenInput(raw);
    } catch (err) {
      if (err instanceof TokenInputError) throw new AuthError(err.message, 'missing');
      throw err;
    }
  }
  if (platform === 'darwin' && !isExtension(env)) return keychain();
  return null;
}
