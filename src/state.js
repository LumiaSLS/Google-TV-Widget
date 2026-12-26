// Between runs the watch library and the last rankings live in the Actions cache. That cache is
// readable by anyone who can run a workflow in the repository, so it is encrypted with a key
// derived from the Simkl token. A new Simkl connection therefore also starts from a clean slate.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const VERSION = 1;
const keyFrom = (secret) => Buffer.from(hkdfSync('sha256', secret, 'simkl-ai-recs', 'state', 32));

export function encryptState(state, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(secret), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify({ version: VERSION, ...state }), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

/** Returns null for anything unreadable: another account's state, an old format, a broken file. */
export function decryptState(buffer, secret) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(secret), buffer.subarray(0, 12));
    decipher.setAuthTag(buffer.subarray(12, 28));
    const text = Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8');
    const state = JSON.parse(text);
    return state.version === VERSION ? state : null;
  } catch {
    return null;
  }
}

export async function loadState(path, secret) {
  const buffer = await readFile(path).catch(() => null);
  return buffer && secret ? decryptState(buffer, secret) : null;
}

export async function saveState(path, state, secret) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, encryptState(state, secret));
}
