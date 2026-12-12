/**
 * The version written into the extension: package.json's, or for a pre-release the tag's
 * (e.g. 0.3.0-beta.1), so the final 0.3.0 counts as newer than the beta people tested.
 */
export function packVersion(pkgVersion, tagVersion) {
  if (!tagVersion) return pkgVersion;
  if (tagVersion !== pkgVersion && !tagVersion.startsWith(`${pkgVersion}-`)) {
    throw new Error(`Tag version ${tagVersion} does not match package.json version ${pkgVersion}.`);
  }
  return tagVersion;
}
