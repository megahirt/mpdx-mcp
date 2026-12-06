import { writeFileSync } from 'node:fs';
import { buildClientSchema, getIntrospectionQuery, printSchema } from 'graphql';
import { DEFAULT_URL } from './api/client.js';
import { schemaPath } from './schema/index.js';

/** Downloads the MPDX GraphQL schema (introspection needs no sign-in) and writes it as SDL. */
export async function fetchSchema(out: string = schemaPath().replace('/dist/', '/src/')): Promise<string> {
  const res = await fetch(process.env.MPDX_API_URL ?? DEFAULT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: getIntrospectionQuery({ inputValueDeprecation: true }) }),
  });
  if (!res.ok) throw new Error(`Schema download failed: HTTP ${res.status}`);
  const body = (await res.json()) as { data?: any; errors?: { message: string }[] };
  if (!body.data) throw new Error(`Schema download failed: ${body.errors?.map((e) => e.message).join('; ')}`);
  writeFileSync(out, printSchema(buildClientSchema(body.data)) + '\n');
  return out;
}
