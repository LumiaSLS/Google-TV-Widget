// GitHub only accepts repository secrets encrypted to the repository's public key, as a libsodium
// "sealed box". The plain value never leaves this page.
import { blake2b } from 'blakejs';
import nacl from 'tweetnacl';

const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));

export function seal(value, publicKeyBase64) {
  const recipient = fromBase64(publicKeyBase64);
  const sender = nacl.box.keyPair();
  const nonceInput = new Uint8Array(64);
  nonceInput.set(sender.publicKey);
  nonceInput.set(recipient, 32);
  const nonce = blake2b(nonceInput, undefined, nacl.box.nonceLength);
  const box = nacl.box(new TextEncoder().encode(value), nonce, recipient, sender.secretKey);
  const sealed = new Uint8Array(32 + box.length);
  sealed.set(sender.publicKey);
  sealed.set(box, 32);
  return toBase64(sealed);
}
