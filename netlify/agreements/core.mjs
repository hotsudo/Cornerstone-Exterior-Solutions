// Online agreements for Cornerstone Exterior Solutions.
//
// The business's own computer publishes each estimate here already encrypted, and a customer opens it with
// the link from their email. The key that unlocks an agreement is the part of that link after "#", which a
// browser never sends to a server. This code therefore stores and returns sealed data only: it cannot read
// a customer's name, address, prices or signature.
//
// This file holds the rules and is independent of where the data is kept, so its tests run without Netlify.
// `netlify/functions/agreements.mjs` connects it to Netlify Blobs.

export const VERSION = 1;
export const SERVICE = 'cornerstone-agreements';
export const BASE = '/api/agreements';
export const MAX_SEALED = 4_400_000; // base64 characters; Netlify allows about 4.5 MB per request
export const MAX_SMALL = 4_000;
export const MAX_STATUS_IDS = 100;

const ID = /^[a-f0-9]{32}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const encoder = new TextEncoder();

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const refuse = (status, error) => json(status, { error });

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function same(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

async function isPublisher(request, publishers) {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(header);
  if (!match || !Array.isArray(publishers) || !publishers.length) return false;
  const fingerprint = await sha256Hex(match[1]);
  let known = false;
  for (const candidate of publishers) known = same(fingerprint, String(candidate).toLowerCase()) || known;
  return known;
}

function sealed(value, limit = MAX_SEALED) {
  return Boolean(
    value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 2
    && typeof value.iv === 'string' && value.iv.length === 16 && BASE64.test(value.iv)
    && typeof value.ct === 'string' && value.ct.length >= 24 && value.ct.length <= limit && BASE64.test(value.ct),
  );
}

function instant(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

async function body(request, limit) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > limit) return null;
  let text;
  try {
    text = await request.text();
  } catch {
    return null;
  }
  if (text.length > limit) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function expired(record, at) {
  return record.status === 'open' && at > Date.parse(record.expires);
}

// What anyone holding the link may see. Everything personal stays inside the sealed parts.
function customerView(record, at) {
  if (record.status === 'accepted') {
    return {
      status: 'accepted', accepted_at: record.accepted.at, online: Boolean(record.accepted.sealed),
      blob: record.blob, signed: record.signed || null,
    };
  }
  if (record.status === 'withdrawn') return { status: 'withdrawn' };
  if (expired(record, at)) return { status: 'expired', expires: record.expires };
  return { status: 'open', blob: record.blob, expires: record.expires };
}

// What the business's computer sees when it checks on its agreements.
function publisherView(record, at) {
  const view = {
    status: expired(record, at) ? 'expired' : record.status, created: record.created, expires: record.expires,
    opened: record.opened || '', has_signed: Boolean(record.signed),
  };
  if (record.accepted) view.accepted = record.accepted;
  return view;
}

async function change(store, key, update, attempts = 4) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const found = await store.get(key);
    const next = update(found ? found.value : null);
    if (next === undefined) return found ? found.value : null;
    const written = await store.put(key, next, found ? { ifMatch: found.etag } : { ifNew: true });
    if (written) return next;
  }
  throw new Error('busy');
}

async function publish(request, store, key, now) {
  const data = await body(request, MAX_SEALED + MAX_SMALL);
  if (!data || !sealed(data.blob) || !HEX64.test(data.proof || '')) return refuse(400, 'invalid');
  const expires = instant(data.expires);
  if (expires === null) return refuse(400, 'invalid');
  let conflict = '';
  const record = await change(store, key, (current) => {
    if (current && current.status !== 'open') {
      conflict = current.status;
      return undefined;
    }
    return {
      v: VERSION, status: 'open', created: current ? current.created : now, updated: now,
      expires: new Date(expires).toISOString(), proof: data.proof, blob: data.blob,
      opened: current ? current.opened : '', accepted: null, signed: null,
    };
  });
  if (conflict) return json(409, { error: conflict, ...publisherView(record, Date.parse(now)) });
  return json(200, publisherView(record, Date.parse(now)));
}

async function close(request, store, key, now) {
  const data = await body(request, MAX_SMALL);
  if (!data || !['withdrawn', 'accepted'].includes(data.state)) return refuse(400, 'invalid');
  let missing = false;
  let conflict = false;
  const record = await change(store, key, (current) => {
    if (!current) {
      missing = true;
      return undefined;
    }
    if (current.status === 'accepted' && current.accepted.sealed) {
      // The customer accepted online first. Their acceptance stays; the business's computer records it.
      conflict = data.state !== 'accepted';
      return undefined;
    }
    if (current.status === data.state) return undefined;
    if (data.state === 'accepted') {
      // Accepted another way, for example on paper. The page then thanks the customer instead of asking again.
      return { ...current, status: 'accepted', updated: now, accepted: { at: now, sealed: null } };
    }
    return { ...current, status: 'withdrawn', updated: now, blob: null, signed: null };
  });
  if (missing) return refuse(404, 'not_found');
  if (conflict) return json(409, { error: 'accepted', ...publisherView(record, Date.parse(now)) });
  return json(200, publisherView(record, Date.parse(now)));
}

async function attachSigned(request, store, key, now) {
  const data = await body(request, MAX_SEALED + MAX_SMALL);
  if (!data || !sealed(data.signed)) return refuse(400, 'invalid');
  let problem = '';
  const record = await change(store, key, (current) => {
    if (!current) {
      problem = 'not_found';
      return undefined;
    }
    if (current.status !== 'accepted') {
      problem = 'not_accepted';
      return undefined;
    }
    // The business now holds the network address and browser of the acceptance, so they are removed here.
    const accepted = { at: current.accepted.at, sealed: current.accepted.sealed };
    return { ...current, updated: now, signed: data.signed, accepted };
  });
  if (problem) return refuse(problem === 'not_found' ? 404 : 409, problem);
  return json(200, publisherView(record, Date.parse(now)));
}

async function statuses(request, store, now) {
  const data = await body(request, 8_000);
  if (!data || !Array.isArray(data.ids) || data.ids.length > MAX_STATUS_IDS
      || !data.ids.every((id) => typeof id === 'string' && ID.test(id))) {
    return refuse(400, 'invalid');
  }
  const docs = {};
  for (const id of new Set(data.ids)) {
    const found = await store.get(`doc/${id}`);
    docs[id] = found ? publisherView(found.value, Date.parse(now)) : { status: 'missing' };
  }
  return json(200, { docs });
}

async function open(store, key, now) {
  const found = await store.get(key);
  if (!found) return refuse(404, 'not_found');
  let record = found.value;
  if (record.status === 'open' && !record.opened && !expired(record, Date.parse(now))) {
    try {
      // The first time the page is opened is noted so the business can follow up. Nothing else is tracked.
      record = await change(store, key, (current) => (
        current && current.status === 'open' && !current.opened ? { ...current, opened: now } : undefined
      ), 2) || record;
    } catch {
      // Noting the first opening is a convenience; the customer still sees the agreement.
    }
  }
  return json(200, customerView(record, Date.parse(now)));
}

async function accept(request, store, key, now, client) {
  const data = await body(request, MAX_SMALL * 2);
  if (!data || typeof data.proof !== 'string' || !HEX64.test(data.proof) || !sealed(data.sealed, MAX_SMALL)) {
    return refuse(400, 'invalid');
  }
  const proof = await sha256Hex(data.proof);
  let problem = '';
  let record;
  try {
    record = await change(store, key, (current) => {
      if (!current) {
        problem = 'not_found';
        return undefined;
      }
      if (!same(proof, current.proof)) {
        problem = 'forbidden';
        return undefined;
      }
      if (current.status === 'accepted') return undefined; // a second tap changes nothing
      if (current.status !== 'open') {
        problem = current.status;
        return undefined;
      }
      if (expired(current, Date.parse(now))) {
        problem = 'expired';
        return undefined;
      }
      return {
        ...current, status: 'accepted', updated: now,
        accepted: { at: now, sealed: data.sealed, ip: client.ip, agent: client.agent },
      };
    });
  } catch {
    return refuse(503, 'busy');
  }
  if (problem === 'not_found') return refuse(404, problem);
  if (problem === 'forbidden') return refuse(403, problem);
  if (problem) return json(409, { error: problem, status: problem });
  return json(200, customerView(record, Date.parse(now)));
}

/**
 * Answer one request.
 *
 * `store` keeps JSON records: `get(key)` resolves to `{ value, etag }` or null, `put(key, value, { ifMatch |
 * ifNew })` resolves to whether it was written, and `remove(key)` deletes.
 */
export async function handle(request, { store, publishers = [], now = () => new Date(), client = {} }) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(`${BASE}/`)) return refuse(404, 'not_found');
  const parts = url.pathname.slice(BASE.length + 1).split('/').filter(Boolean);
  const method = request.method.toUpperCase();
  const stamp = now().toISOString();
  const visitor = {
    ip: String(client.ip || '').slice(0, 64),
    agent: String(request.headers.get('user-agent') || '').slice(0, 300),
  };
  try {
    if (parts.length === 1 && parts[0] === 'ping' && method === 'GET') {
      return json(200, { service: SERVICE, v: VERSION, publisher: await isPublisher(request, publishers) });
    }
    if (parts.length === 1 && parts[0] === 'status' && method === 'POST') {
      if (!await isPublisher(request, publishers)) return refuse(403, 'forbidden');
      return await statuses(request, store, stamp);
    }
    if (parts[0] !== 'doc' || !ID.test(parts[1] || '') || parts.length > 3) return refuse(404, 'not_found');
    const key = `doc/${parts[1]}`;
    const action = parts[2] || '';
    if (!action && method === 'GET') return await open(store, key, stamp);
    if (action === 'accept' && method === 'POST') return await accept(request, store, key, stamp, visitor);
    const publisherRoute = (!action && (method === 'PUT' || method === 'DELETE'))
      || (action === 'close' && method === 'POST') || (action === 'signed' && method === 'PUT');
    if (!publisherRoute) return refuse(405, 'method_not_allowed');
    if (!await isPublisher(request, publishers)) return refuse(403, 'forbidden');
    if (!action && method === 'PUT') return await publish(request, store, key, stamp);
    if (!action && method === 'DELETE') {
      await store.remove(key);
      return json(200, { status: 'removed' });
    }
    if (action === 'close') return await close(request, store, key, stamp);
    return await attachSigned(request, store, key, stamp);
  } catch (error) {
    return refuse(error && error.message === 'busy' ? 503 : 500, error && error.message === 'busy' ? 'busy' : 'server_error');
  }
}

/** A store kept in memory, for tests and for trying the page on one computer. */
export function memoryStore() {
  const records = new Map();
  let counter = 0;
  return {
    records,
    async get(key) {
      const found = records.get(key);
      return found ? { value: structuredClone(found.value), etag: found.etag } : null;
    },
    async put(key, value, condition = {}) {
      const found = records.get(key);
      if (condition.ifNew && found) return false;
      if (condition.ifMatch && (!found || found.etag !== condition.ifMatch)) return false;
      counter += 1;
      records.set(key, { value: structuredClone(value), etag: `"${counter}"` });
      return true;
    },
    async remove(key) {
      records.delete(key);
    },
  };
}
