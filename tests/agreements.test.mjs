// Tests for the online agreement function and the page's sealing code.
// Run with: node --test "tests/*.test.mjs"
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BASE, MAX_SEALED, handle, memoryStore } from '../netlify/agreements/core.mjs';
import {
  acceptanceBytes, cleanName, derive, money, openDocument, parseFragment, prettyDay, seal, termPoints, unseal,
} from '../static/agreement/agreement-core.js';
import { start } from './dev-server.mjs';

const sha = (text) => createHash('sha256').update(text).digest('hex');
const KEY = randomBytes(32).toString('base64url');
const PUBLISHERS = [sha(KEY)];
const SECRET = 'Zk3vQ9d_Lm2xT7aB-c8Rw1Yp6NfHs4Ue';
const DOC = {
  v: 1, kind: 'estimate', number: 'E-0042', issued_day: '2026-12-01', valid_until: '2026-12-31',
  business: { name: 'Cornerstone Exterior Solutions LLC', owner: 'Sam Example', phone: '573-555-0100', email: 'owner@example.com' },
  customer: { name: 'Jordan Example', organization: 'Example Dental' }, service: 'Window Cleaning',
  service_address: '100 Example Street, Linn', scope: '', display: { quantities: true, unit_prices: true },
  lines: [{ description: 'Standard window', quantity: '20', unit: '$3.00', amount: 6000 }], subtotal: 6000,
  tax_lines: [], total: 6000, note: '', payment_terms: 'Payment is due when the work is finished.',
  terms: { revision: 1, text: '1. Scope. We perform only the work listed.\n2. Price. These prices apply.' },
  sha256: 'a'.repeat(64), pdf: '', pdf_name: 'Estimate E-0042.pdf',
};

function world(at = '2026-12-01T18:00:00.000Z') {
  const state = { store: memoryStore(), clock: new Date(at) };
  state.call = async (method, path, { body, key, agent = 'TestBrowser/1.0' } = {}) => {
    const headers = { 'user-agent': agent };
    if (key) headers.authorization = `Bearer ${key}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await handle(new Request(`https://example.test${BASE}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }), { store: state.store, publishers: PUBLISHERS, now: () => state.clock, client: { ip: '203.0.113.9' } });
    return { status: response.status, data: await response.json(), headers: response.headers };
  };
  return state;
}

async function published(state, { expires = '2027-01-01T06:00:00Z' } = {}) {
  const keys = await derive(SECRET);
  const blob = await seal(keys.key, keys.id, 'doc', new TextEncoder().encode(JSON.stringify(DOC)));
  const result = await state.call('PUT', `/doc/${keys.id}`, { key: KEY, body: { blob, expires, proof: sha(keys.proof) } });
  assert.equal(result.status, 200);
  return keys;
}

async function acceptance(keys, signer = 'Jordan Example') {
  return { proof: keys.proof, sealed: await seal(keys.key, keys.id, 'acceptance', acceptanceBytes(DOC, signer)) };
}

test('only a recognized computer can publish, close, list or remove agreements', async () => {
  const state = world();
  const keys = await derive(SECRET);
  const body = { blob: { iv: 'A'.repeat(16), ct: 'B'.repeat(40) }, expires: '2027-01-01T06:00:00Z', proof: 'c'.repeat(64) };
  for (const key of [undefined, randomBytes(32).toString('base64url'), 'short']) {
    assert.equal((await state.call('PUT', `/doc/${keys.id}`, { key, body })).status, 403);
    assert.equal((await state.call('POST', '/status', { key, body: { ids: [keys.id] } })).status, 403);
    assert.equal((await state.call('POST', `/doc/${keys.id}/close`, { key, body: { state: 'withdrawn' } })).status, 403);
    assert.equal((await state.call('DELETE', `/doc/${keys.id}`, { key })).status, 403);
    assert.equal((await state.call('PUT', `/doc/${keys.id}/signed`, { key, body: { signed: body.blob } })).status, 403);
    assert.equal((await state.call('GET', '/ping', { key })).data.publisher, false);
  }
  assert.deepEqual((await state.call('GET', '/ping', { key: KEY })).data, { service: 'cornerstone-agreements', v: 1, publisher: true });
  assert.equal(state.store.records.size, 0);
});

test('a site with no publisher listed refuses every publishing key', async () => {
  const response = await handle(new Request(`https://example.test${BASE}/ping`, { headers: { authorization: `Bearer ${KEY}` } }),
    { store: memoryStore(), publishers: [] });
  assert.equal((await response.json()).publisher, false);
});

test('a customer opens the sealed agreement with the link and accepts it once', async () => {
  const state = world();
  const keys = await published(state);

  const first = await state.call('GET', `/doc/${keys.id}`);
  assert.equal(first.status, 200);
  assert.equal(first.data.status, 'open');
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await openDocument(keys.key, keys.id, first.data.blob), DOC);
  assert.equal(JSON.stringify(first.data).includes('Jordan'), false, 'nothing readable leaves the server');

  let status = await state.call('POST', '/status', { key: KEY, body: { ids: [keys.id, 'f'.repeat(32)] } });
  assert.equal(status.data.docs[keys.id].status, 'open');
  assert.equal(status.data.docs[keys.id].opened, '2026-12-01T18:00:00.000Z');
  assert.equal(status.data.docs['f'.repeat(32)].status, 'missing');

  state.clock = new Date('2026-12-02T15:30:00Z');
  await state.call('GET', `/doc/${keys.id}`);
  status = await state.call('POST', '/status', { key: KEY, body: { ids: [keys.id] } });
  assert.equal(status.data.docs[keys.id].opened, '2026-12-01T18:00:00.000Z', 'only the first opening is noted');

  const accepted = await state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys) });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.status, 'accepted');
  assert.equal(accepted.data.accepted_at, '2026-12-02T15:30:00.000Z');
  assert.equal(accepted.data.online, true);

  state.clock = new Date('2026-12-02T15:31:00Z');
  const again = await state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys, 'Someone Else') });
  assert.equal(again.status, 200);
  assert.equal(again.data.accepted_at, '2026-12-02T15:30:00.000Z', 'a second tap changes nothing');

  status = await state.call('POST', '/status', { key: KEY, body: { ids: [keys.id] } });
  const record = status.data.docs[keys.id];
  assert.equal(record.status, 'accepted');
  assert.equal(record.accepted.ip, '203.0.113.9');
  assert.equal(record.accepted.agent, 'TestBrowser/1.0');
  const signed = JSON.parse(new TextDecoder().decode(await unseal(keys.key, keys.id, 'acceptance', record.accepted.sealed)));
  assert.equal(signed.signer, 'Jordan Example');
  assert.equal(signed.sha256, DOC.sha256);
  assert.equal(signed.agreed, true);
});

test('accepting needs the proof that only the link holds', async () => {
  const state = world();
  const keys = await published(state);
  const forged = await acceptance(keys);
  forged.proof = 'd'.repeat(64);
  assert.equal((await state.call('POST', `/doc/${keys.id}/accept`, { body: forged })).status, 403);
  assert.equal((await state.call('POST', `/doc/${keys.id}/accept`, { body: { proof: keys.proof } })).status, 400);
  assert.equal((await state.call('POST', `/doc/${'0'.repeat(32)}/accept`, { body: await acceptance(keys) })).status, 404);
  assert.equal((await state.call('GET', `/doc/${keys.id}`)).data.status, 'open');
});

test('an expired estimate cannot be opened or accepted', async () => {
  const state = world();
  const keys = await published(state, { expires: '2026-12-03T06:00:00Z' });
  state.clock = new Date('2026-12-03T06:00:01Z');
  const view = await state.call('GET', `/doc/${keys.id}`);
  assert.deepEqual(view.data, { status: 'expired', expires: '2026-12-03T06:00:00.000Z' });
  const attempt = await state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys) });
  assert.equal(attempt.status, 409);
  assert.equal(attempt.data.status, 'expired');
  const status = await state.call('POST', '/status', { key: KEY, body: { ids: [keys.id] } });
  assert.equal(status.data.docs[keys.id].status, 'expired');
  assert.equal(status.data.docs[keys.id].opened, '', 'an expired page is not counted as opened');
});

test('a withdrawn agreement is taken down and cannot be accepted or republished', async () => {
  const state = world();
  const keys = await published(state);
  const closed = await state.call('POST', `/doc/${keys.id}/close`, { key: KEY, body: { state: 'withdrawn' } });
  assert.equal(closed.data.status, 'withdrawn');
  assert.deepEqual((await state.call('GET', `/doc/${keys.id}`)).data, { status: 'withdrawn' });
  assert.equal(state.store.records.get(`doc/${keys.id}`).value.blob, null, 'the sealed agreement is deleted');
  const attempt = await state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys) });
  assert.equal(attempt.status, 409);
  assert.equal(attempt.data.status, 'withdrawn');
  const blob = await seal(keys.key, keys.id, 'doc', new Uint8Array(40));
  const republish = await state.call('PUT', `/doc/${keys.id}`, { key: KEY, body: { blob, expires: '2027-01-01T06:00:00Z', proof: sha(keys.proof) } });
  assert.equal(republish.status, 409);
});

test('an estimate accepted another way thanks the customer instead of asking again', async () => {
  const state = world();
  const keys = await published(state);
  await state.call('POST', `/doc/${keys.id}/close`, { key: KEY, body: { state: 'accepted' } });
  const view = await state.call('GET', `/doc/${keys.id}`);
  assert.equal(view.data.status, 'accepted');
  assert.equal(view.data.online, false);
  const attempt = await state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys) });
  assert.equal(attempt.status, 200);
  assert.equal(attempt.data.online, false, 'the earlier acceptance stands');
});

test('an online acceptance is never lost to a later withdrawal', async () => {
  const state = world();
  const keys = await published(state);
  await state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys) });
  const withdrawn = await state.call('POST', `/doc/${keys.id}/close`, { key: KEY, body: { state: 'withdrawn' } });
  assert.equal(withdrawn.status, 409);
  assert.equal(withdrawn.data.status, 'accepted');
  assert.ok(withdrawn.data.accepted.sealed, 'the business still receives the acceptance');
  assert.equal((await state.call('GET', `/doc/${keys.id}`)).data.status, 'accepted');
});

test('the signed copy is added after acceptance and the visitor details are then removed', async () => {
  const state = world();
  const keys = await published(state);
  const signed = await seal(keys.key, keys.id, 'signed', new TextEncoder().encode('%PDF-signed'));
  assert.equal((await state.call('PUT', `/doc/${keys.id}/signed`, { key: KEY, body: { signed } })).status, 409);
  await state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys) });
  const attached = await state.call('PUT', `/doc/${keys.id}/signed`, { key: KEY, body: { signed } });
  assert.equal(attached.status, 200);
  assert.equal(attached.data.has_signed, true);
  assert.equal('ip' in attached.data.accepted, false);
  assert.equal('agent' in attached.data.accepted, false);
  const view = await state.call('GET', `/doc/${keys.id}`);
  assert.equal(new TextDecoder().decode(await unseal(keys.key, keys.id, 'signed', view.data.signed)), '%PDF-signed');
  assert.equal((await state.call('DELETE', `/doc/${keys.id}`, { key: KEY })).data.status, 'removed');
  assert.equal((await state.call('GET', `/doc/${keys.id}`)).status, 404);
});

test('malformed and oversized requests are refused', async () => {
  const state = world();
  const keys = await derive(SECRET);
  const good = { blob: { iv: 'A'.repeat(16), ct: 'B'.repeat(40) }, expires: '2027-01-01T06:00:00Z', proof: 'c'.repeat(64) };
  const bad = [
    { ...good, blob: { iv: 'A'.repeat(16), ct: 'B'.repeat(MAX_SEALED + 4) } },
    { ...good, blob: { iv: 'short', ct: 'B'.repeat(40) } },
    { ...good, blob: { iv: 'A'.repeat(16), ct: '<script>'.repeat(5) } },
    { ...good, blob: { iv: 'A'.repeat(16), ct: 'B'.repeat(40), extra: 1 } },
    { ...good, expires: 'soon' },
    { ...good, proof: 'nope' },
  ];
  for (const body of bad) assert.equal((await state.call('PUT', `/doc/${keys.id}`, { key: KEY, body })).status, 400);
  assert.equal((await state.call('PUT', '/doc/not-an-id', { key: KEY, body: good })).status, 404);
  assert.equal((await state.call('PATCH', `/doc/${keys.id}`, { key: KEY, body: good })).status, 405);
  assert.equal((await state.call('POST', '/status', { key: KEY, body: { ids: ['x'] } })).status, 400);
  assert.equal((await state.call('POST', '/status', { key: KEY, body: { ids: Array(101).fill(keys.id) } })).status, 400);
  assert.equal((await state.call('POST', `/doc/${keys.id}/close`, { key: KEY, body: { state: 'open' } })).status, 400);
  assert.equal((await state.call('POST', `/doc/${keys.id}/close`, { key: KEY, body: { state: 'withdrawn' } })).status, 404);
  assert.equal(state.store.records.size, 0);
});

test('two acceptances arriving together record exactly one', async () => {
  const state = world();
  const keys = await published(state);
  const results = await Promise.all([
    state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys, 'First Person') }),
    state.call('POST', `/doc/${keys.id}/accept`, { body: await acceptance(keys, 'Second Person') }),
  ]);
  assert.deepEqual(results.map((result) => result.status), [200, 200]);
  const record = state.store.records.get(`doc/${keys.id}`).value;
  const signer = JSON.parse(new TextDecoder().decode(await unseal(keys.key, keys.id, 'acceptance', record.accepted.sealed))).signer;
  assert.ok(['First Person', 'Second Person'].includes(signer));
});

test('a sealed agreement opens only with its own link and purpose', async () => {
  const keys = await derive(SECRET);
  const other = await derive('A'.repeat(32));
  const blob = await seal(keys.key, keys.id, 'doc', new TextEncoder().encode(JSON.stringify(DOC)));
  await assert.rejects(openDocument(other.key, other.id, blob));
  await assert.rejects(openDocument(keys.key, other.id, blob));
  await assert.rejects(unseal(keys.key, keys.id, 'signed', blob));
  assert.equal(keys.id.length, 32);
  assert.notEqual(keys.id, other.id);
});

test('the page opens what the Cornerstone app seals', async () => {
  // Fixed values shared with the app's tests (tests/test_online_agreements.py), so both sides keep one format.
  const keys = await derive(SECRET);
  assert.equal(keys.id, 'e559a9ec311414ba2d3d5bdea1e10231');
  assert.equal(keys.proof, '0495b4b9fa3fe81c86d01b64113fd823c50b63824b9e2e5b9f473816dd23446f');
  const sealed = {
    iv: 'AAECAwQFBgcICQoL',
    ct: 'bXoQSelfbcily5oFC8d/AVv8WoiXOOkTMT4cFv6IwusN75SMgQBCaeqbEVyaAwL2if5xJbqzkYN8eAG/iqNpUdKj5qQPcGj7kC8/n0mUjPmChdpL3YM8RGIYNusKjIDNDOb8Kg==',
  };
  const doc = await openDocument(keys.key, keys.id, sealed);
  assert.equal(doc.number, 'E-0042');
  assert.equal(doc.note, 'Café — 20 windows');
});

test('the page reads the link, names and amounts the way customers expect', () => {
  assert.equal(parseFragment(`#${SECRET}`), SECRET);
  assert.equal(parseFragment('#accept'), null);
  assert.equal(parseFragment(''), null);
  assert.equal(parseFragment(`#${SECRET}x`), null);
  assert.equal(cleanName('  Jordan   Example '), 'Jordan Example');
  assert.equal(cleanName('J'), '');
  assert.equal(money(6000), '$60.00');
  assert.equal(money(123456789), '$1,234,567.89');
  assert.equal(money(-720), '−$7.20');
  assert.equal(money(5), '$0.05');
  assert.equal(prettyDay('2026-12-31'), 'December 31, 2026');
  assert.equal(prettyDay('2027-01-01'), 'January 1, 2027');
  assert.deepEqual(termPoints(DOC.terms.text)[0], { number: '1', title: 'Scope', text: 'We perform only the work listed.' });
  assert.deepEqual(termPoints('Plain sentence.')[0], { number: '', title: '', text: 'Plain sentence.' });
});

// A choice of options (Cornerstone 1.36.0, online_agreements._payload for kind "options"): the customer picks one.
const OPTIONS = {
  ...DOC, kind: 'options', lines: [], total: 13600, pdf_name: 'Estimate E-0042 options.pdf',
  options: [
    { label: 'Outside only', lines: [{ description: 'Standard window', quantity: '12', unit: '$8.00', amount: 9600 }],
      subtotal: 13600, tax_lines: [], total: 13600 },
    { label: 'Inside and outside', lines: [{ description: 'Inside as well', quantity: '14', unit: '$3.00 each', amount: 4200 }],
      subtotal: 17800, tax_lines: [], total: 17800 },
  ],
};

test('a choice of options opens, and the acceptance names the option the customer chose', async () => {
  const keys = await derive(SECRET);
  const blob = await seal(keys.key, keys.id, 'doc', new TextEncoder().encode(JSON.stringify(OPTIONS)));
  const doc = await openDocument(keys.key, keys.id, blob);
  assert.deepEqual(doc.options.map((option) => [option.label, option.total]), [['Outside only', 13600], ['Inside and outside', 17800]]);
  const accepted = JSON.parse(new TextDecoder().decode(acceptanceBytes(doc, 'Jordan Example', new Date('2026-12-08T18:00:00Z'), 1)));
  assert.deepEqual(accepted, { v: 1, signer: 'Jordan Example', agreed: true, number: 'E-0042', sha256: DOC.sha256,
    at: '2026-12-08T18:00:00.000Z', option: 1, label: 'Inside and outside' });
  assert.throws(() => acceptanceBytes(doc, 'Jordan Example'), /Choose one of the options/);
  assert.throws(() => acceptanceBytes(doc, 'Jordan Example', new Date(), 2), /Choose one of the options/);
  // A single estimate's acceptance is unchanged.
  assert.equal('option' in JSON.parse(new TextDecoder().decode(acceptanceBytes(DOC, 'Jordan Example'))), false);
});

test('options that cannot be shown properly are refused', async () => {
  const keys = await derive(SECRET);
  for (const broken of [{ ...OPTIONS, options: OPTIONS.options.slice(0, 1) }, { ...OPTIONS, options: undefined },
    { ...OPTIONS, options: [OPTIONS.options[0], { ...OPTIONS.options[1], label: '' }] },
    { ...OPTIONS, options: [OPTIONS.options[0], { ...OPTIONS.options[1], total: 'lots' }] }]) {
    const blob = await seal(keys.key, keys.id, 'doc', new TextEncoder().encode(JSON.stringify(broken)));
    await assert.rejects(openDocument(keys.key, keys.id, blob), /unsupported/);
  }
});

test('the server keeps a chosen option sealed like any acceptance', async () => {
  const state = world();
  const keys = await derive(SECRET);
  const blob = await seal(keys.key, keys.id, 'doc', new TextEncoder().encode(JSON.stringify(OPTIONS)));
  assert.equal((await state.call('PUT', `/doc/${keys.id}`, { key: KEY, body: { blob, expires: '2027-01-01T06:00:00Z', proof: sha(keys.proof) } })).status, 200);
  const sealed = await seal(keys.key, keys.id, 'acceptance', acceptanceBytes(OPTIONS, 'Jordan Example', new Date(), 0));
  const accepted = await state.call('POST', `/doc/${keys.id}/accept`, { body: { proof: keys.proof, sealed } });
  assert.equal(accepted.status, 200);
  const status = await state.call('POST', '/status', { key: KEY, body: { ids: [keys.id] } });
  const record = status.data.docs[keys.id];
  assert.equal(record.status, 'accepted');
  const clear = JSON.parse(new TextDecoder().decode(await unseal(keys.key, keys.id, 'acceptance', record.accepted.sealed)));
  assert.deepEqual([clear.option, clear.label], [0, 'Outside only']);
});

test('the function states its address as plain text, which Netlify needs, and it matches the rules', async () => {
  const source = await readFile(new URL('../netlify/functions/agreements.mjs', import.meta.url), 'utf8');
  const match = /export const config = \{ path: '([^'`$]+)' \};/.exec(source);
  assert.ok(match, 'config.path must be a plain quoted string: Netlify does not evaluate expressions');
  assert.equal(match[1], `${BASE}/*`);
});

test('the page is served with its protective headers and no outside scripts', async () => {
  const running = await start({ publishers: PUBLISHERS });
  try {
    const page = await fetch(`${running.url}/agreement/`);
    assert.equal(page.status, 200);
    const policy = page.headers.get('content-security-policy');
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /script-src 'self';/);
    assert.match(policy, /connect-src 'self'/);
    assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
    const html = await page.text();
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
    assert.equal(/<script(?![^>]*src="\/agreement\/)/.test(html), false, 'only the page’s own script');
    assert.equal(/style="/.test(html), false, 'no inline styles, which the policy would block');
    const script = await readFile(new URL('../static/agreement/agreement.js', import.meta.url), 'utf8');
    assert.equal(/innerHTML|insertAdjacentHTML|document\.write|eval\(/.test(script), false, 'agreement text is never treated as markup');
    assert.equal((await fetch(`${running.url}${BASE}/ping`)).status, 200);
  } finally {
    await running.close();
  }
});
