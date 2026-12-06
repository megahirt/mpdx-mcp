import { test, expect } from 'vitest';
import { decodeJwtExp, isExpired } from '../../src/auth/jwt.js';
import { jwt } from '../helpers/jwt.js';

test('decodeJwtExp reads exp seconds', () =>
  expect(decodeJwtExp(jwt({ exp: 1_800_000_000 }))).toEqual(new Date(1_800_000_000_000)));
test('decodeJwtExp null for garbage', () => expect(decodeJwtExp('not-a-jwt')).toBeNull());
test('isExpired true when past', () => expect(isExpired(jwt({ exp: 100 }), new Date(200_000))).toBe(true));
test('isExpired false when future', () => expect(isExpired(jwt({ exp: 300 }), new Date(200_000))).toBe(false));
test('isExpired false when exp missing', () => expect(isExpired(jwt({}))).toBe(false));
