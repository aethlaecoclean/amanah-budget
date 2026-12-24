// Passkeys: Face ID, a fingerprint or the device PIN, through the browser's built-in WebAuthn.
//
// A passkey does two jobs here. It proves who is asking, and it produces a secret (the "PRF" extension)
// that locks a copy of the recovery code, so a new phone can open the encrypted backup without typing it.
// Passkeys are carried between devices by the person's own Apple, Google or password manager account.

const te = new TextEncoder(), td = new TextDecoder();
export const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (str) => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const PRF = { prf: { eval: { first: te.encode('qist-budget-backup-v1') } } }; // never change: it is part of every backup's lock

export const supported = () => !!(window.isSecureContext && window.PublicKeyCredential && navigator.credentials?.create);

const secret = (cred) => cred.getClientExtensionResults().prf?.results?.first || null;

export async function create(challenge) {
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: unb64u(challenge), rp: { name: 'Qist Budget' },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `Qist budget, ${new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`, displayName: 'Qist Budget' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    hints: ['client-device'], attestation: 'none', timeout: 120000, extensions: PRF
  } });
  const r = cred.response;
  return {
    id: cred.id, secret: secret(cred), // some password managers only give the secret on the next use
    proof: { id: cred.id, clientData: b64u(r.clientDataJSON), publicKey: b64u(r.getPublicKey()), alg: r.getPublicKeyAlgorithm() }
  };
}

// Without an id, the device offers whichever Qist passkeys it holds.
export async function use(challenge, id) {
  const cred = await navigator.credentials.get({ publicKey: {
    challenge: unb64u(challenge), userVerification: 'required', timeout: 120000, extensions: PRF,
    allowCredentials: id ? [{ type: 'public-key', id: unb64u(id) }] : []
  } });
  const r = cred.response;
  return { id: cred.id, secret: secret(cred), proof: { id: cred.id, clientData: b64u(r.clientDataJSON), authData: b64u(r.authenticatorData), signature: b64u(r.signature) } };
}

// For unlocking on this device, where nothing is sent anywhere.
export const localChallenge = () => b64u(crypto.getRandomValues(new Uint8Array(32)));

async function lockKey(prf) {
  const base = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: te.encode('qist-wrap-v1') }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function wrap(prf, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return b64u(iv) + '.' + b64u(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await lockKey(prf), te.encode(JSON.stringify(obj))));
}
export async function unwrap(prf, text) {
  const [iv, ct] = text.split('.');
  return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, await lockKey(prf), unb64u(ct))));
}
