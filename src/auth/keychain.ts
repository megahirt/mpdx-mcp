import { spawn } from 'node:child_process';

export type Runner = (args: string[], input?: string) => Promise<{ code: number; stdout: string }>;

const SERVICE = 'mpdx-mcp';
const ACCOUNT = 'api-token';
const NOT_FOUND = 44;

export const runSecurity: Runner = (args, input) =>
  new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout }));
    child.stdin.end(input ?? '');
  });

export async function getToken(run: Runner = runSecurity): Promise<string | null> {
  const { code, stdout } = await run(['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w']);
  if (code === NOT_FOUND) return null;
  if (code !== 0) throw new Error(`Keychain lookup failed (security exit ${code})`);
  return stdout.trim() || null;
}

/** Stores the token. It is sent on stdin to `security -i`, so it never appears in a process list. */
export async function setToken(token: string, run: Runner = runSecurity): Promise<void> {
  if (!/^[A-Za-z0-9._-]+$/.test(token)) throw new Error('That does not look like an MPDX API token.');
  const { code } = await run(
    ['-i'],
    `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -w "${token}"\n`,
  );
  // `security -i` exits 0 even if a command fails, so confirm the item is readable.
  const check = await run(['find-generic-password', '-s', SERVICE, '-a', ACCOUNT]);
  if (code !== 0 || check.code !== 0) throw new Error('Saving the token to the Keychain failed.');
}

export async function deleteToken(run: Runner = runSecurity): Promise<void> {
  const { code } = await run(['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT]);
  if (code !== 0 && code !== NOT_FOUND) throw new Error(`Keychain delete failed (security exit ${code})`);
}
