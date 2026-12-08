// The parts of the agreement page that do not touch the screen: opening the sealed agreement with the key
// from the link, sealing the customer's acceptance, and formatting. Kept separate so they can be tested.

export const PREFIX = 'cornerstone-agreement/v1/';
export const API = '/api/agreements';
const SECRET = /^[A-Za-z0-9_-]{32}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The secret is everything after "#" in the link. A browser never sends that part to a server. */
export function parseFragment(hash) {
  const value = String(hash || '').replace(/^#/, '').trim();
  return SECRET.test(value) ? value : null;
}

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function toBase64(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** From the link's secret: where the agreement is kept, the key that opens it, and the proof needed to accept. */
export async function derive(secret) {
  const [id, keyBytes, proof] = await Promise.all([
    sha256(`${PREFIX}id\n${secret}`), sha256(`${PREFIX}key\n${secret}`), sha256(`${PREFIX}accept\n${secret}`),
  ]);
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { id: hex(id).slice(0, 32), key, proof: hex(proof) };
}

const context = (id, purpose) => encoder.encode(`${PREFIX}${purpose}\n${id}`);

export async function unseal(key, id, purpose, sealed) {
  const clear = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(sealed.iv), additionalData: context(id, purpose) }, key, fromBase64(sealed.ct),
  );
  return new Uint8Array(clear);
}

export async function seal(key, id, purpose, bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(id, purpose) }, key, bytes);
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(sealed)) };
}

/** A choice of options (kind "options"): two or more, each named, with its own lines and total. */
function readableOptions(value) {
  return Array.isArray(value.options) && value.options.length >= 2 && value.options.every((option) => option
    && typeof option.label === 'string' && option.label && Array.isArray(option.lines) && Number.isFinite(option.total));
}

export async function openDocument(key, id, sealed) {
  const value = JSON.parse(decoder.decode(await unseal(key, id, 'doc', sealed)));
  if (!value || value.v !== 1) throw new Error('unsupported');
  if (value.kind === 'options') {
    if (!readableOptions(value)) throw new Error('unsupported');
    return value;
  }
  if (!['estimate', 'change_order'].includes(value.kind) || !Array.isArray(value.lines)) {
    throw new Error('unsupported');
  }
  return value;
}

/** What the customer agreed to, sealed for the business. With options it names the one they chose. */
export function acceptanceBytes(doc, signer, at = new Date(), option = null) {
  const accepted = { v: 1, signer, agreed: true, number: doc.number, sha256: doc.sha256, at: at.toISOString() };
  if (doc.kind === 'options') {
    if (!Number.isInteger(option) || !doc.options[option]) throw new Error('Choose one of the options.');
    accepted.option = option;
    accepted.label = doc.options[option].label;
  }
  return encoder.encode(JSON.stringify(accepted));
}

/** A name someone could sign with: trimmed, single spaced, 2 to 120 characters. */
export function cleanName(value) {
  const name = String(value || '').replace(/\s+/g, ' ').trim();
  return name.length >= 2 && name.length <= 120 ? name : '';
}

export function money(cents) {
  const amount = Math.abs(Number(cents) || 0);
  const text = `$${Math.floor(amount / 100).toLocaleString('en-US')}.${String(Math.round(amount % 100)).padStart(2, '0')}`;
  return Number(cents) < 0 ? `−${text}` : text;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];

/** "2026-12-31" → "December 31, 2026", without shifting the day by time zone. */
export function prettyDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (!match) return '';
  return `${MONTHS[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
}

export const KIND = {
  estimate: { name: 'Estimate', lower: 'estimate' },
  change_order: { name: 'Change order', lower: 'change order' },
  options: { name: 'Estimate', lower: 'estimate' },
};

/** Split the terms into numbered points ("1. Scope. …") so each one reads as its own line. */
export function termPoints(text) {
  return String(text || '').split(/\n+/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const match = /^(\d+)\.\s+([^.]{1,60})\.\s+(.*)$/.exec(line);
    return match ? { number: match[1], title: match[2], text: match[3] } : { number: '', title: '', text: line };
  });
}

export function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || '';
}
