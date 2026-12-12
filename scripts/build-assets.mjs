// Copies the GraphQL files the server reads at runtime into dist/. Works on macOS, Linux and Windows.
import { chmodSync, cpSync, mkdirSync, readdirSync } from 'node:fs';

mkdirSync('dist/schema', { recursive: true });
mkdirSync('dist/graphql', { recursive: true });
cpSync('src/schema/schema.graphql', 'dist/schema/schema.graphql');
for (const f of readdirSync('src/graphql').filter((f) => f.endsWith('.graphql'))) cpSync(`src/graphql/${f}`, `dist/graphql/${f}`);
if (process.platform !== 'win32') chmodSync('dist/index.js', 0o755);
