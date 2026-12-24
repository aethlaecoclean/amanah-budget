// Checks what a browser sends when someone creates or uses a passkey (WebAuthn).
// New passkeys aren't asked to prove which device made them, so only the public key is kept.
import { b64u, unb64u } from './util.js';

const ES256 = -7, RS256 = -257;
const sha = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', data));

export const importKey = (alg, spki) => {
  const kind = { [ES256]: { name: 'ECDSA', namedCurve: 'P-256' }, [RS256]: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } }[alg];
  if (!kind) throw new Error('unsupported key');
  return crypto.subtle.importKey('spki', unb64u(spki), kind, false, ['verify']);
};

// Returns the challenge and site if this came from one of our own app addresses, else null.
export function checkClient(clientData, type, apps) {
  try {
    const raw = unb64u(clientData); const c = JSON.parse(new TextDecoder().decode(raw));
    const app = apps.find((u) => u.origin === c.origin);
    return c.type === type && app && !c.crossOrigin ? { raw, challenge: c.challenge, host: app.hostname } : null;
  } catch (e) { return null; }
}

// Passkeys sign in DER; WebCrypto wants the two 32-byte numbers side by side.
export function derToRaw(der) {
  const out = new Uint8Array(64); let p = der[1] & 0x80 ? 2 + (der[1] & 0x7f) : 2;
  for (const end of [32, 64]) {
    if (der[p] !== 2) throw new Error('bad signature');
    let n = der.subarray(p + 2, p + 2 + der[p + 1]); p += 2 + der[p + 1];
    while (n.length > 32 && n[0] === 0) n = n.subarray(1);
    if (n.length > 32) throw new Error('bad signature');
    out.set(n, end - n.length);
  }
  return out;
}

export async function checkAssertion(key, body, client) {
  try {
    const data = unb64u(body.authData); const sig = unb64u(body.signature);
    if (data.length < 37 || b64u(data.subarray(0, 32)) !== b64u(await sha(new TextEncoder().encode(client.host)))) return false;
    if ((data[32] & 5) !== 5) return false; // the person was there, and passed Face ID, fingerprint or PIN
    const signed = new Uint8Array(data.length + 32); signed.set(data); signed.set(await sha(client.raw), data.length);
    const es = key.alg === ES256;
    return await crypto.subtle.verify(es ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5', await importKey(key.alg, key.spki), es ? derToRaw(sig) : sig, signed);
  } catch (e) { return false; }
}
