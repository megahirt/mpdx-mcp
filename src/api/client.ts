import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readToken } from '../auth/token.js';
import { decodeJwtExp, isExpired } from '../auth/jwt.js';
import { refreshSteps } from '../auth/notices.js';
import { isExtension } from '../runtime.js';

export const DEFAULT_URL = 'https://api.mpdx.org/graphql';
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const LOGIN_COMMAND = `node ${resolve(projectRoot, 'dist', 'index.js')} login`;
export const REFRESH_HELP =
  `Log in at https://mpdx.org, open https://mpdx.org/api/auth/session, copy \`user.apiToken\`, then run \`${LOGIN_COMMAND}\` in a terminal.`;

export type AuthErrorKind = 'missing' | 'expired' | 'rejected';

export class AuthError extends Error {
  kind: AuthErrorKind;
  constructor(reason = 'Your MPDX token is missing, expired or was rejected.', kind: AuthErrorKind = 'rejected', expiredOn?: Date | null) {
    // In the extension, a reason from the token box (e.g. a bad paste) leads the steps; the generic ones are implied by the heading.
    const pasteProblem = kind === 'missing' && reason !== 'No MPDX token is saved.' ? `${reason}\n\n` : '';
    super(isExtension() ? `${pasteProblem}${refreshSteps(kind, expiredOn)}` : `${reason} ${REFRESH_HELP}`);
    this.name = 'AuthError';
    this.kind = kind;
  }
}

export interface GraphqlErrorInfo { message: string; path?: unknown }

export class ApiError extends Error {
  operationName?: string;
  graphqlErrors?: GraphqlErrorInfo[];
  constructor(message: string, opts: { operationName?: string; graphqlErrors?: GraphqlErrorInfo[] } = {}) {
    super(message);
    this.name = 'ApiError';
    this.operationName = opts.operationName;
    this.graphqlErrors = opts.graphqlErrors;
  }
}

export interface GqlClient {
  request<T = any>(query: string, variables?: Record<string, unknown>, operationName?: string): Promise<T>;
  /** Calls MPDX's REST API (`/api/v2/<path>`), used where GraphQL lacks an operation (contact merges). */
  rest<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T>;
}

export interface ClientOptions {
  getToken?: () => Promise<string | null>;
  fetch?: typeof fetch;
  url?: string;
}

function redactor(token: string): (s: string) => string {
  const pieces = [token, ...token.split('.').filter((p) => p.length >= 8)];
  return (s) => pieces.reduce((acc, p) => acc.split(p).join('[redacted]'), s);
}

const isMutation = (query: string) => /^\s*mutation\b/.test(query.replace(/^\s*(#.*\n\s*)*/, ''));

export function createClient(opts: ClientOptions = {}): GqlClient {
  const getToken = opts.getToken ?? (() => readToken());
  const doFetch = opts.fetch ?? fetch;
  const url = opts.url ?? process.env.MPDX_API_URL ?? DEFAULT_URL;
  const restBase = url.replace(/\/graphql\/?$/, '/api/v2/');

  async function authToken(): Promise<string> {
    const token = await getToken();
    if (!token) throw new AuthError('No MPDX token is saved.', 'missing');
    if (isExpired(token)) throw new AuthError('Your MPDX token has expired.', 'expired', decodeJwtExp(token));
    return token;
  }

  /** Sends once, plus one retry on network error or 5xx when `retryable`. Never leaks the token. */
  async function send(target: string, init: RequestInit, retryable: boolean, label: string, redact: (s: string) => string) {
    let res: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const last = attempt === 1 || !retryable;
      try {
        res = await doFetch(target, init);
      } catch (err) {
        if (last) {
          const msg = redact(err instanceof Error ? err.message : String(err));
          throw new ApiError(`Could not reach MPDX${label}: ${msg}`);
        }
        continue;
      }
      if (res.status >= 500 && !last) continue;
      break;
    }
    if (res!.status === 401) throw new AuthError('MPDX rejected your token.', 'rejected');
    if (res!.status === 403) {
      throw new ApiError(`MPDX says your account doesn't have permission to do that${label}. Your token is fine; this is about what your MPDX account can access.`);
    }
    return res!;
  }

  async function readJson(res: Response): Promise<any> {
    const text = await res.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  return {
    async request(query, variables = {}, operationName) {
      const token = await authToken();
      const redact = redactor(token);
      const label = operationName ? ` (${operationName})` : '';
      const res = await send(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ query, variables, operationName }),
        },
        !isMutation(query),
        label,
        redact,
      );
      if (!res.ok) throw new ApiError(`MPDX returned HTTP ${res.status}${label}.`, { operationName });

      const body = ((await readJson(res)) ?? {}) as { data?: unknown; errors?: GraphqlErrorInfo[] };
      if (body.errors?.length) {
        const errs = body.errors.map((e) => ({ message: redact(String(e.message)), path: e.path }));
        if (errs.some((e) => /unauthori[sz]ed|not authenticated|expired token/i.test(e.message)) && !body.data) {
          throw new AuthError('MPDX rejected your token.', 'rejected');
        }
        throw new ApiError(`MPDX error${label}: ${errs.map((e) => e.message).join('; ')}`, {
          operationName,
          graphqlErrors: errs,
        });
      }
      return body.data as any;
    },

    async rest(method, path, body) {
      const token = await authToken();
      const redact = redactor(token);
      const label = ` (${method} ${path})`;
      const res = await send(
        restBase + path.replace(/^\//, ''),
        {
          method,
          headers: { 'Content-Type': 'application/vnd.api+json', Accept: 'application/vnd.api+json', Authorization: `Bearer ${token}` },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        method === 'GET',
        label,
        redact,
      );
      const parsed = await readJson(res);
      if (!res.ok) {
        const detail = Array.isArray(parsed?.errors)
          ? parsed.errors.map((e: any) => e.detail ?? e.title ?? JSON.stringify(e)).join('; ')
          : `HTTP ${res.status}`;
        throw new ApiError(`MPDX error${label}: ${redact(String(detail))}`);
      }
      return parsed;
    },
  };
}
