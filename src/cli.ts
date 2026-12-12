import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { setToken, deleteToken } from './auth/keychain.js';
import { parseTokenInput } from './auth/tokenInput.js';
import { decodeJwtExp, isExpired } from './auth/jwt.js';
import { fetchSchema } from './schemaFetch.js';
import { serve } from './server.js';
import { createClient } from './api/client.js';
import { whoami } from './tools/account.js';



async function promptHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const muted = new Writable({ write: (_c, _e, cb) => cb() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  const answer = await new Promise<string>((resolve) => rl.question('', resolve));
  rl.close();
  process.stdout.write('\n');
  return answer;
}

async function login(): Promise<void> {
  console.log('Log in at https://mpdx.org, open https://mpdx.org/api/auth/session, and paste below either the whole page or just the apiToken value.');
  const token = parseTokenInput(await promptHidden('MPDX token page or token: '));
  if (isExpired(token)) throw new Error('That token has already expired. Copy a fresh one.');
  await setToken(token);
  const exp = decodeJwtExp(token);
  console.log(`Saved to the Keychain.${exp ? ` It expires ${exp.toLocaleString()}.` : ''}`);
}

export type Command = (args: string[]) => Promise<void>;
export const commands: Record<string, Command> = {
  serve: () => serve(),
  whoami: async () => console.log(JSON.stringify(await whoami(createClient()), null, 2)),
  login: () => login(),
  'fetch-schema': async () => console.log(`Wrote ${await fetchSchema()}`),
  logout: async () => {
    await deleteToken();
    console.log('Token removed from the Keychain.');
  },
};

export async function runCli(argv: string[]): Promise<void> {
  const [name = 'serve', ...rest] = argv;
  const cmd = commands[name];
  if (!cmd) throw new Error(`Unknown command "${name}". Commands: ${Object.keys(commands).join(', ')}`);
  await cmd(rest);
}
