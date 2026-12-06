import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, type GraphQLSchema } from 'graphql';

const here = dirname(fileURLToPath(import.meta.url));
export const schemaPath = () => join(here, 'schema.graphql');
export const graphqlDir = () => join(here, '..', 'graphql');

let cached: GraphQLSchema | undefined;
export function loadSchema(): GraphQLSchema {
  cached ??= buildSchema(readFileSync(schemaPath(), 'utf8'), { assumeValidSDL: true });
  return cached;
}
