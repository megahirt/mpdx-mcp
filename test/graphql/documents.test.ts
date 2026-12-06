import { test, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, validate } from 'graphql';
import { loadSchema, graphqlDir } from '../../src/schema/index.js';

const files = readdirSync(graphqlDir()).filter((f) => f.endsWith('.graphql'));

test('schema loads and has core MPDX types', () => {
  const s = loadSchema();
  for (const name of ['Contact', 'Person', 'Donation']) expect(s.getType(name)).toBeTruthy();
  const m = s.getMutationType()!.getFields();
  for (const name of ['mergePeople', 'updateDuplicate', 'updateContact', 'updatePerson', 'updateAddress']) expect(m[name]).toBeTruthy();
  const q = s.getQueryType()!.getFields();
  for (const name of ['contactDuplicates', 'personDuplicates']) expect(q[name]).toBeTruthy();
});

test.each(files.length ? files : ['(none yet)'])('%s validates against checked-in schema', (f) => {
  if (f === '(none yet)') return;
  const doc = readFileSync(join(graphqlDir(), f), 'utf8');
  expect(validate(loadSchema(), parse(doc)).map((e) => e.message)).toEqual([]);
});

test('edit snapshots fetch statusValid and validValues', () => {
  const doc = readFileSync(join(graphqlDir(), 'contacts.graphql'), 'utf8');
  expect(doc).toMatch(/statusValid/);
  expect((doc.match(/validValues/g) ?? []).length).toBeGreaterThanOrEqual(3); // address, email, phone
});
