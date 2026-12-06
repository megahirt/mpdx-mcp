import type { GqlClient } from '../../src/api/client.js';

export interface Call { kind: 'gql' | 'rest'; name?: string; query?: string; variables?: any; method?: string; path?: string; body?: any }

/** A GqlClient whose responses come from handlers keyed by operation name (gql) or "METHOD path" (rest). */
export function fakeClient(handlers: Record<string, (vars: any) => any>): GqlClient & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    async request(query, variables = {}, operationName) {
      const name = operationName ?? /(?:query|mutation)\s+(\w+)/.exec(query)?.[1];
      calls.push({ kind: 'gql', name, query, variables });
      const h = handlers[name ?? ''];
      if (!h) throw new Error(`fakeClient: no handler for ${name}`);
      return h(variables);
    },
    async rest(method, path, body) {
      calls.push({ kind: 'rest', method, path, body });
      const h = handlers[`${method} ${path}`];
      if (!h) throw new Error(`fakeClient: no handler for ${method} ${path}`);
      return h(body);
    },
  };
}
