/* FinJournal OS v14.19.0 — the lock of the app on this device.
 *
 * A 4-digit code, and Face ID / fingerprint where the device has it
 * (WebAuthn platform authenticator). Everything stays on the device:
 * the code only as a salted hash, the face never leaves the system.
 *
 * It protects an open, signed-in app from someone who picks up the
 * device. It does not replace the account password: after MAX_TRIES
 * wrong codes only a new sign-in with the password opens the app. */
export const PIN_LENGTH = 4;
export const MAX_TRIES = 5;
/** Away longer than this: the app asks again when you come back. */
export const RELOCK_MS = 5 * 60 * 1000;
const ROUNDS = 210000;

const store = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const keyOf = (userId) => `fj-lock-${userId}`;
const askedKey = (userId) => `fj-lock-asked-${userId}`;
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

export function readLock(userId) {
  if (!userId) return null;
  const raw = store()?.getItem(keyOf(userId));
  if (!raw) return null;
  try {
    const lock = JSON.parse(raw);
    if (lock?.salt && lock?.hash) return lock;
  } catch { /* below */ }
  // Damaged entry: the password opens the app, never nothing at all.
  return { out: true };
}
const write = (userId, lock) => store()?.setItem(keyOf(userId), JSON.stringify(lock));
export function removeLock(userId) { store()?.removeItem(keyOf(userId)); }

export const wasAsked = (userId) => Boolean(store()?.getItem(askedKey(userId)));
export const markAsked = (userId) => { try { store()?.setItem(askedKey(userId), '1'); } catch { /* full */ } };

/** Digits only; Persian and Arabic digits count as the same digits. */
export const pinDigits = (text) => String(text ?? '')
  .replace(/[۰-۹]/g, (d) => d.charCodeAt(0) - 0x06f0)
  .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
  .replace(/\D/g, '').slice(0, PIN_LENGTH);

async function hashPin(pin, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return toB64(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256));
}

/** Sets a new code; Face ID that is already on stays on. */
export async function setPin(userId, pin) {
  if (pinDigits(pin) !== pin || pin.length !== PIN_LENGTH) throw new Error('The code needs 4 digits.');
  const salt = random(16);
  const hash = await hashPin(pin, salt, ROUNDS);
  write(userId, { salt: toB64(salt), hash, rounds: ROUNDS, cred: readLock(userId)?.cred || null, fails: 0 });
}

/** → { ok, left }: left = tries that remain; 0 = password needed. */
export async function checkPin(userId, pin) {
  const lock = readLock(userId);
  if (!lock || lock.out) return { ok: false, left: 0 };
  // Counted before the check, so closing the app does not win a try.
  const fails = (Number(lock.fails) || 0) + 1;
  write(userId, { ...lock, fails, out: fails >= MAX_TRIES });
  const ok = (await hashPin(pin, fromB64(lock.salt), lock.rounds)) === lock.hash;
  if (ok) write(userId, { ...lock, fails: 0 });
  return { ok, left: ok ? MAX_TRIES : MAX_TRIES - fails };
}

/** Only the account password opens the app from now on. */
export function requirePassword(userId) {
  const lock = readLock(userId);
  if (lock) write(userId, { ...lock, out: true });
}
/** After a sign-in with the password: a used-up lock is taken away
 *  (and offered again), a good one stays for the next start. */
export function afterSignIn(userId) {
  const lock = readLock(userId);
  if (lock?.out) { removeLock(userId); store()?.removeItem(askedKey(userId)); }
  else if (lock) write(userId, { ...lock, fails: 0 });
}

/* ---------- Face ID / fingerprint ---------- */
export async function bioAvailable() {
  try {
    return Boolean(await globalThis.PublicKeyCredential
      ?.isUserVerifyingPlatformAuthenticatorAvailable?.());
  } catch { return false; }
}
export function bioName(nav = globalThis.navigator) {
  const ua = nav?.userAgent || '';
  if (/iPhone|iPad|iPod|Macintosh/.test(ua)) return 'Face ID or Touch ID';
  if (/Windows/.test(ua)) return 'Windows Hello';
  return 'Face or fingerprint';
}
/** Must be called from a tap. */
export async function enableBio(userId, accountName) {
  const lock = readLock(userId);
  if (!lock || lock.out) throw new Error('Set a code first.');
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: random(32),
    rp: { name: 'FinJournal OS' },
    // A random handle: nothing about the account goes into it.
    user: { id: random(16), name: accountName || 'FinJournal OS', displayName: 'FinJournal OS' },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: {
      authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged',
    },
    timeout: 60000,
  } });
  write(userId, { ...readLock(userId), cred: toB64(cred.rawId) });
}
export function disableBio(userId) {
  const lock = readLock(userId);
  if (lock) write(userId, { ...lock, cred: null });
}
/** True only when the device itself confirmed the person. */
export async function checkBio(userId, signal) {
  const lock = readLock(userId);
  if (!lock?.cred || lock.out) return false;
  const answer = await navigator.credentials.get({ signal, publicKey: {
    challenge: random(32), userVerification: 'required', timeout: 60000,
    allowCredentials: [{ type: 'public-key', id: fromB64(lock.cred), transports: ['internal'] }],
  } });
  const flags = new Uint8Array(answer.response.authenticatorData)[32];
  const ok = toB64(answer.rawId) === lock.cred && (flags & 0x05) === 0x05; // present + verified
  if (ok) write(userId, { ...lock, fails: 0 });
  return ok;
}
