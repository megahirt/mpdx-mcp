import { test, expect } from 'vitest';
import { parseTokenInput, TokenInputError } from '../../src/auth/tokenInput.js';
import { jwt } from '../helpers/jwt.js';

const t = jwt({ exp: 1_800_000_000 });

test('bare token', () => expect(parseTokenInput(t)).toBe(t));
test('quotes and whitespace', () => expect(parseTokenInput(` "${t}"\n`)).toBe(t));
test('whole session JSON, pretty-printed', () =>
  expect(parseTokenInput(JSON.stringify({ user: { apiToken: t, name: 'x' }, expires: 'y' }, null, 2))).toBe(t));
test('session JSON without a token (logged out)', () => expect(() => parseTokenInput('{}')).toThrow(/log in at https:\/\/mpdx\.org/i));
test('session JSON with null apiToken', () => expect(() => parseTokenInput('{"user":{"apiToken":null}}')).toThrow(/log in/i));
test('other JSON', () => expect(() => parseTokenInput('[1,2]')).toThrow(/doesn't look like the MPDX token page/));
test('broken JSON', () => expect(() => parseTokenInput('{"user":')).toThrow(/doesn't look like the MPDX token page/));
test('garbage text', () => expect(() => parseTokenInput('hello there')).toThrow(/doesn't look like an MPDX token/));
test('empty', () => expect(() => parseTokenInput('  ')).toThrow(/empty/i));
test('errors are TokenInputError', () => expect(() => parseTokenInput('')).toThrow(TokenInputError));

test('a paste from a browser JSON viewer (tree text with labels) still yields the token', () => {
  const firefox = `JSON\tRaw Data\tHeaders\nSave\tCopy\tCollapse All\tExpand All\tFilter JSON\nuser:\t\nname:\t"A B"\napiToken:\t"${t}"\nexpires:\t"2026-12-23"`;
  expect(parseTokenInput(firefox)).toBe(t);
  const chrome = `Pretty-print\n{"user":{"apiToken":"${t}"},"expires":"x"}`;
  expect(parseTokenInput(chrome)).toBe(t);
});
test('a "apiToken": "…" fragment yields the token', () => expect(parseTokenInput(`"apiToken": "${t}",`)).toBe(t));
test('a viewer paste while logged out says to log in', () => expect(() => parseTokenInput('user:\napiToken:\tnull\nexpires: "x"')).toThrow(/log in/i));
