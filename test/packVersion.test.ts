import { test, expect } from 'vitest';
// @ts-expect-error plain .mjs build script
import { packVersion } from '../scripts/pack-version.mjs';

test('a release uses the package version', () => expect(packVersion('0.3.0', undefined)).toBe('0.3.0'));
test('a pre-release tag gives the bundle its own version, so the final release is newer', () => {
  expect(packVersion('0.3.0', '0.3.0-beta.1')).toBe('0.3.0-beta.1');
});
test('a tag that does not match package.json is refused', () => {
  expect(() => packVersion('0.3.0', '0.4.0')).toThrow(/does not match/);
  expect(() => packVersion('0.3.0', '0.3.0.1')).toThrow(/does not match/);
});
