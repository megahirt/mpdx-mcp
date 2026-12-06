import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, print, visit, type DocumentNode, type FragmentDefinitionNode, Kind } from 'graphql';
import { graphqlDir } from '../schema/index.js';

let ops: Map<string, string> | undefined;

/** Returns a standalone document for the named operation, including the fragments it uses. */
export function op(name: string): string {
  if (!ops) {
    ops = new Map();
    const fragments = new Map<string, FragmentDefinitionNode>();
    const docs: DocumentNode[] = readdirSync(graphqlDir())
      .filter((f) => f.endsWith('.graphql'))
      .map((f) => parse(readFileSync(join(graphqlDir(), f), 'utf8')));
    for (const d of docs) for (const def of d.definitions) if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def);
    for (const d of docs) {
      for (const def of d.definitions) {
        if (def.kind !== Kind.OPERATION_DEFINITION || !def.name) continue;
        const needed = new Map<string, FragmentDefinitionNode>();
        const collect = (node: unknown) =>
          visit(node as any, {
            FragmentSpread(s) {
              const f = fragments.get(s.name.value);
              if (f && !needed.has(f.name.value)) { needed.set(f.name.value, f); collect(f); }
            },
          });
        collect(def);
        ops.set(def.name.value, [def, ...needed.values()].map((n) => print(n)).join('\n\n'));
      }
    }
  }
  const doc = ops.get(name);
  if (!doc) throw new Error(`Unknown GraphQL operation ${name}`);
  return doc;
}
