import { z } from 'zod';
import {
  parse, validate, Kind, isObjectType, isInputObjectType, isInterfaceType, isEnumType, isUnionType,
  type GraphQLSchema, type GraphQLField, type GraphQLArgument, type GraphQLInputField,
} from 'graphql';
import type { GqlClient } from '../api/client.js';
import { resolveAccountListId } from '../config.js';
import { loadSchema } from '../schema/index.js';
import type { Registrar } from '../server.js';

export const QUERY_OUTPUT_CAP = 200_000;

/** Throws unless `doc` parses, contains only query operations, and validates against the schema. */
export function assertReadOnly(doc: string, schema: GraphQLSchema = loadSchema()): void {
  const ast = parse(doc);
  for (const def of ast.definitions) {
    if (def.kind === Kind.OPERATION_DEFINITION && def.operation !== 'query') {
      throw new Error(`run_query is read-only: the document contains a ${def.operation}. Use the write tools to change data.`);
    }
    if (def.kind !== Kind.OPERATION_DEFINITION && def.kind !== Kind.FRAGMENT_DEFINITION) {
      throw new Error('run_query is read-only: only query operations and fragments are allowed.');
    }
  }
  const errors = validate(schema, ast);
  if (errors.length) throw new Error(`Query does not match the MPDX schema:\n${errors.map((e) => `- ${e.message}`).join('\n')}`);
}

export async function runQuery(
  client: GqlClient,
  args: { query: string; variables?: Record<string, unknown>; operationName?: string; accountListId?: string },
) {
  assertReadOnly(args.query);
  const variables = { ...(args.variables ?? {}) };
  if (/\$accountListId\b/.test(args.query) && variables.accountListId === undefined) {
    variables.accountListId = await resolveAccountListId(client, args.accountListId);
  }
  const data = await client.request(args.query, variables, args.operationName);
  const text = JSON.stringify(data);
  if (text.length <= QUERY_OUTPUT_CAP) return { data };
  return {
    truncated: true,
    note: `Result was ${Math.round(text.length / 1000)} KB, over the 200 KB limit. Showing the first part as raw JSON text; narrow the query (fewer fields, filters, smaller "first") to see everything.`,
    partial: text.slice(0, QUERY_OUTPUT_CAP - 10_000),
  };
}

const argInfo = (a: GraphQLArgument | GraphQLInputField) => ({ name: a.name, type: String(a.type), description: a.description ?? undefined });
const fieldInfo = (f: GraphQLField<unknown, unknown>) => ({
  name: f.name, type: String(f.type), description: f.description ?? undefined,
  args: f.args.length ? f.args.map(argInfo) : undefined,
});

export function describeSchema(name: string, schema: GraphQLSchema = loadSchema()) {
  const [typeName, fieldName] = name.split('.');
  const type = schema.getType(typeName);
  if (type && fieldName) {
    if (!(isObjectType(type) || isInterfaceType(type) || isInputObjectType(type))) return { notFound: true, suggestions: [] };
    const f: any = type.getFields()[fieldName];
    if (!f) return { notFound: true, suggestions: Object.keys(type.getFields()).filter((n) => n.toLowerCase().includes(fieldName.toLowerCase())).slice(0, 10) };
    return { name, type: String(f.type), description: f.description ?? undefined, args: (f.args ?? []).map(argInfo) };
  }
  if (type) {
    if (isObjectType(type) || isInterfaceType(type)) return { name, kind: isObjectType(type) ? 'OBJECT' : 'INTERFACE', description: type.description ?? undefined, fields: Object.values(type.getFields()).map(fieldInfo) };
    if (isInputObjectType(type)) return { name, kind: 'INPUT_OBJECT', fields: Object.values(type.getFields()).map(argInfo) };
    if (isEnumType(type)) return { name, kind: 'ENUM', values: type.getValues().map((v) => v.name) };
    if (isUnionType(type)) return { name, kind: 'UNION', types: type.getTypes().map((t) => t.name) };
    return { name, kind: 'SCALAR' };
  }
  const needle = typeName.toLowerCase();
  return {
    notFound: true,
    suggestions: Object.keys(schema.getTypeMap()).filter((n) => !n.startsWith('__') && n.toLowerCase().includes(needle)).slice(0, 10),
  };
}

export const registerQueryTools: Registrar = (tool, { client }) => {
  tool(
    'run_query',
    'Run a read-only GraphQL query against MPDX for custom reports. Mutations are rejected. If the query declares $accountListId it is filled in automatically. Lists in MPDX are paginated (first/after, pageInfo, totalCount): check pageInfo.hasNextPage and say so when results are partial. Use describe_schema to find fields.',
    {
      query: z.string(),
      variables: z.record(z.string(), z.unknown()).optional(),
      operationName: z.string().optional(),
      accountListId: z.string().optional(),
    },
    (args) => runQuery(client, args),
  );
  tool(
    'describe_schema',
    'Look up the MPDX GraphQL schema: pass a type name (e.g. "Contact", "ContactFilterSetInput") or "Type.field" (e.g. "Query.donations") to see fields, arguments and types.',
    { name: z.string() },
    ({ name }) => describeSchema(name),
  );
};
