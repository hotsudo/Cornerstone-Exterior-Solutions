// The customer's agreement page. It opens the sealed agreement with the key from the link, shows it, and
// records the customer's acceptance. Text is always added as text, never as markup.
import {
  API, KIND, acceptanceBytes, cleanName, derive, firstName, fromBase64, money, openDocument, parseFragment,
  prettyDay, seal, termPoints, unseal,
} from './agreement-core.js';

const app = document.getElementById('app');
const PHONE = '573-230-2241';
let session = null; // { id, key, proof, doc }
let downloads = [];
let choice = null; // the option the customer picked, when the agreement offers a choice of options
const choiceListeners = [];

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === false || value === null || value === undefined) continue;
    if (name === 'class') node.className = value;
    else if (name === 'text') node.textContent = value;
    else if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else node.setAttribute(name, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function show(...nodes) {
  app.replaceChildren(...nodes.flat().filter(Boolean));
  app.removeAttribute('aria-busy');
}

function phoneLink(number = PHONE) {
  return el('a', { href: `tel:+1${number.replace(/\D/g, '').replace(/^1/, '')}`, text: number });
}

function notice(title, ...paragraphs) {
  document.title = `${title} | Cornerstone Exterior Solutions`;
  show(el('section', { class: 'notice' }, el('h1', { text: title }), paragraphs));
}

const help = () => el('p', {}, 'Reply to the email this link came in, or call ', phoneLink(), ', and we’ll help right away.');

function fileLink(bytes, name, label, primary) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  downloads.push(url);
  return el('a', { class: primary ? 'button' : 'button quiet', href: url, download: name, text: label });
}

function facts(doc) {
  const rows = [
    ['Service address', doc.service_address || 'To be confirmed'],
    ['Date', prettyDay(doc.issued_day)],
    doc.kind === 'estimate' ? ['Valid until', prettyDay(doc.valid_until)] : ['Adds to estimate', doc.estimate_number || ''],
    doc.po_number ? ['PO number', doc.po_number] : null,
  ].filter((row) => row && row[1]);
  return el('dl', { class: 'facts' }, rows.map(([label, value]) => el('div', {}, el('dt', { text: label }), el('dd', { text: value }))));
}

function lineTable(doc) {
  const display = doc.display || {};
  const quantities = display.quantities !== false;
  const rates = display.unit_prices !== false;
  const head = el('tr', {},
    el('th', { scope: 'col', text: 'Description' }),
    quantities && el('th', { scope: 'col', class: 'number', text: 'Qty' }),
    rates && el('th', { scope: 'col', class: 'number', text: 'Rate' }),
    el('th', { scope: 'col', class: 'number', text: 'Amount' }));
  const rows = doc.lines.map((line) => el('tr', {},
    el('td', { text: line.description || '' }),
    quantities && el('td', { class: 'number', 'data-label': 'Qty', text: String(line.quantity || '') }),
    rates && el('td', { class: 'number', 'data-label': 'Rate', text: line.unit || '' }),
    el('td', { class: 'number amount', text: money(line.amount) })));
  const totals = el('div', { class: 'totals' });
  if (Array.isArray(doc.tax_lines) && doc.tax_lines.length) {
    totals.append(el('p', {}, el('span', { text: 'Subtotal' }), el('span', { text: money(doc.subtotal) })));
    for (const tax of doc.tax_lines) {
      totals.append(el('p', {}, el('span', { text: `${tax.label} (${tax.percent}%)` }), el('span', { text: money(tax.amount) })));
    }
  }
  totals.append(el('p', { class: 'total' }, el('span', { text: 'Total' }), el('span', { text: money(doc.total) })));
  return [el('table', { class: 'lines' }, el('thead', {}, head), el('tbody', {}, rows)), totals];
}

function termsBlock(doc) {
  const points = termPoints(doc.terms && doc.terms.text);
  if (!points.length) return null;
  return el('section', { class: 'terms' },
    el('h2', { text: 'Terms' }),
    el('ol', {}, points.map((point) => el('li', {}, point.title && el('strong', { text: `${point.title}. ` }), point.text))));
}

function choose(index) {
  choice = index;
  for (const listener of choiceListeners) listener();
}

function optionCard(doc, option, index, locked) {
  const id = `option-${index}`;
  const radio = el('input', {
    type: 'radio', name: 'option', id, value: String(index), checked: choice === index, disabled: locked,
    'aria-label': `Option ${index + 1}: ${option.label}, ${money(option.total)}`, onchange: () => choose(index),
  });
  const card = el('section', { class: choice === index ? 'option chosen' : 'option', 'aria-labelledby': `${id}-name` },
    el('label', { class: 'option-head', for: id }, radio,
      el('span', { class: 'option-name', id: `${id}-name` }, el('small', { text: `Option ${index + 1}` }), option.label),
      el('strong', { class: 'option-total', text: money(option.total) })),
    lineTable({ ...option, display: doc.display }));
  choiceListeners.push(() => {
    card.classList.toggle('chosen', choice === index);
    radio.checked = choice === index;
  });
  return card;
}

function optionsSheet(doc, pdfBytes, locked) {
  const customer = doc.customer || {};
  const who = customer.name || customer.organization || '';
  const count = doc.options.length;
  return el('article', { class: 'sheet' },
    el('header', { class: 'sheet-head' },
      el('p', { class: 'eyebrow', text: `Estimate ${doc.number}` }),
      el('h1', { text: doc.service ? `Your ${doc.service.toLowerCase()} options` : 'Your options' }),
      who && el('p', { class: 'for' }, 'Prepared for ', el('strong', { text: who }),
        customer.name && customer.organization ? `, ${customer.organization}` : '')),
    facts({ ...doc, kind: 'estimate' }),
    doc.scope && el('p', { class: 'scope' }, el('strong', { text: 'Work: ' }), doc.scope),
    !locked && el('p', { class: 'lead', text: `Here are your ${count} options. Each is priced on its own: choose the one you want, then accept it below.` }),
    el('div', { class: 'options', role: 'radiogroup', 'aria-label': 'Your options' },
      doc.options.map((option, index) => optionCard(doc, option, index, locked))),
    doc.payment_terms && el('section', {}, el('h2', { text: 'Payment' }), el('p', { text: doc.payment_terms })),
    termsBlock(doc),
    pdfBytes && el('p', { class: 'copy' }, fileLink(pdfBytes, doc.pdf_name || `Estimate ${doc.number} options.pdf`, 'Download a PDF of your options', false)));
}

function sheet(doc, pdfBytes, locked = false) {
  if (doc.kind === 'options') return optionsSheet(doc, pdfBytes, locked);
  const kind = KIND[doc.kind];
  const customer = doc.customer || {};
  const who = customer.name || customer.organization || '';
  const annual = doc.annual_terms && Object.entries(doc.annual_terms).filter(([, value]) => value);
  return el('article', { class: 'sheet' },
    el('header', { class: 'sheet-head' },
      el('p', { class: 'eyebrow', text: `${kind.name} ${doc.number}` }),
      el('h1', { text: doc.service || kind.name }),
      who && el('p', { class: 'for' }, 'Prepared for ', el('strong', { text: who }),
        customer.name && customer.organization ? `, ${customer.organization}` : '')),
    facts(doc),
    doc.scope && el('p', { class: 'scope' }, el('strong', { text: 'Work: ' }), doc.scope),
    doc.kind === 'change_order' && doc.note && el('p', { class: 'scope' }, el('strong', { text: 'Change: ' }), doc.note),
    lineTable(doc),
    annual && annual.length ? el('section', {}, el('h2', { text: 'Annual package terms' }),
      el('dl', { class: 'pairs' }, annual.map(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })]))) : null,
    doc.kind === 'estimate' && doc.note && el('section', {}, el('h2', { text: 'Note' }), el('p', { class: 'note', text: doc.note })),
    doc.payment_terms && el('section', {}, el('h2', { text: 'Payment' }), el('p', { text: doc.payment_terms })),
    termsBlock(doc),
    pdfBytes && el('p', { class: 'copy' }, fileLink(pdfBytes, doc.pdf_name || `${kind.name} ${doc.number}.pdf`, 'Download a PDF copy', false)));
}

function contactLine(doc) {
  const business = doc.business || {};
  const owner = firstName(business.owner) || 'us';
  const mail = business.email && el('a', {
    href: `mailto:${business.email}?subject=${encodeURIComponent(`Question about ${KIND[doc.kind].lower} ${doc.number}`)}`,
    text: business.email,
  });
  return el('p', { class: 'fine' }, `Have a question or want something changed? Call or text ${owner} at `,
    phoneLink(business.phone || PHONE), mail ? [' or email ', mail] : null, '.');
}

function acceptLabel(doc) {
  if (doc.kind !== 'options') return `Accept ${KIND[doc.kind].lower} · ${money(doc.total)}`;
  const option = doc.options[choice];
  return option ? `Accept ${option.label} · ${money(option.total)}` : 'Accept the option you chose';
}

function acceptPanel(doc) {
  const kind = KIND[doc.kind].lower;
  const options = doc.kind === 'options';
  const error = el('p', { class: 'error', role: 'alert', hidden: true });
  const name = el('input', {
    id: 'signer', name: 'signer', type: 'text', autocomplete: 'name', autocapitalize: 'words', maxlength: '120',
    required: true, placeholder: 'First and last name',
  });
  const agree = el('input', { id: 'agree', name: 'agree', type: 'checkbox', required: true });
  const button = el('button', { type: 'submit', class: 'button', text: acceptLabel(doc) });
  const chosen = options ? el('p', { class: 'chosen-line', 'aria-live': 'polite' }) : null;
  const showChoice = () => {
    button.textContent = acceptLabel(doc);
    if (!chosen) return;
    const option = doc.options[choice];
    chosen.replaceChildren(option ? el('span', {}, 'You chose ', el('strong', { text: option.label }), ` · ${money(option.total)}`)
      : el('span', { text: 'Choose one of the options above.' }));
  };
  if (options) {
    showChoice();
    choiceListeners.push(() => { error.hidden = true; showChoice(); });
  }
  const fail = (message, focus) => {
    error.textContent = message;
    error.hidden = false;
    button.disabled = false;
    button.textContent = acceptLabel(doc);
    if (focus) focus.focus();
  };
  const form = el('form', {
    class: 'accept-form', novalidate: true,
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      if (options && !doc.options[choice]) {
        const first = document.getElementById('option-0');
        return fail('Please choose one of the options above.', first);
      }
      const signer = cleanName(name.value);
      if (!signer) return fail('Please type your first and last name.', name);
      if (!agree.checked) return fail(options ? 'Please tick the box to agree to the option you chose.' : `Please tick the box to agree to this ${kind}.`, agree);
      const picked = options ? doc.options[choice].label : '';
      button.disabled = true;
      button.textContent = 'Saving your acceptance…';
      try {
        const sealed = await seal(session.key, session.id, 'acceptance', acceptanceBytes(doc, signer, new Date(), options ? choice : null));
        const response = await fetch(`${API}/doc/${session.id}/accept`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
          body: JSON.stringify({ proof: session.proof, sealed }),
        });
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.status === 'accepted') return render(data, { justNow: signer, chosen: picked });
        if (response.status === 409 && (data.status === 'expired' || data.status === 'withdrawn')) return render(data);
        return fail(`We couldn’t save that just now. Please try again, or call ${PHONE}.`);
      } catch {
        return fail('We couldn’t reach our server. Check your connection and try again.');
      }
    },
  },
  chosen,
  el('label', { for: 'signer', text: 'Your full name' }), name,
  el('label', { class: 'check', for: 'agree' }, agree,
    el('span', { text: options ? 'I have read the option I chose and agree to its work, price and terms shown above.'
      : `I have read this ${kind} and agree to the work, price and terms shown above.` })),
  error, button,
  el('p', { class: 'fine', text: 'Typing your name and choosing Accept is your signature.' }));
  return el('section', { class: 'accept', id: 'accept' }, el('h2', { text: options ? 'Accept your option' : `Accept this ${kind}` }), form, contactLine(doc));
}

function stickyBar(doc) {
  const amount = el('strong', { text: money(doc.total) });
  const caption = el('small', { text: 'Total' });
  if (doc.kind === 'options') {
    const update = () => {
      const option = doc.options[choice];
      caption.textContent = option ? option.label : `${doc.options.length} options`;
      amount.textContent = option ? money(option.total) : `from ${money(Math.min(...doc.options.map((row) => row.total)))}`;
    };
    update();
    choiceListeners.push(update);
  }
  const bar = el('div', { class: 'sticky' },
    el('span', {}, caption, amount),
    // A button, not a "#accept" link: the address's "#…" holds the key and must stay as it is.
    el('button', { class: 'button', type: 'button', text: doc.kind === 'options' ? 'Choose and accept' : 'Review and accept', onclick: () => {
      const target = document.getElementById('accept');
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const field = document.getElementById('signer');
      if (field) field.focus({ preventScroll: true });
    } }));
  if ('IntersectionObserver' in window) {
    requestAnimationFrame(() => {
      const target = document.getElementById('accept');
      if (target) new IntersectionObserver(([entry]) => bar.classList.toggle('hidden', entry.isIntersecting)).observe(target);
    });
  }
  return bar;
}

async function acceptedPanel(doc, data, options) {
  const kind = KIND[doc.kind];
  const signer = options.justNow || '';
  const day = prettyDay(new Date(data.accepted_at).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }));
  const owner = firstName(doc.business && doc.business.owner) || 'We';
  let signedBytes = null;
  if (data.signed) {
    try {
      signedBytes = await unseal(session.key, session.id, 'signed', data.signed);
    } catch {
      signedBytes = null;
    }
  }
  const name = firstName(signer || (doc.customer && doc.customer.name));
  const lead = doc.kind !== 'options' ? `${kind.name} ${doc.number} was accepted on ${day}.`
    : options.chosen ? `You chose ${options.chosen} from estimate ${doc.number} on ${day}.`
      : `Your choice from estimate ${doc.number} was accepted on ${day}.`;
  const panel = el('section', { class: 'done', id: 'done', tabindex: '-1' },
    el('p', { class: 'tick', 'aria-hidden': 'true', text: '✓' }),
    el('h1', { text: name ? `Thank you, ${name}!` : 'Thank you!' }),
    el('p', { class: 'lead', text: lead }),
    el('p', { text: `${owner} will contact you to schedule the work.` }),
    signedBytes
      ? el('p', {}, fileLink(signedBytes, `${kind.name} ${doc.number} signed.pdf`, 'Download your signed copy', true))
      : data.online ? el('p', { class: 'fine', id: 'pending-copy', text: 'Your signed copy will appear on this page in a few minutes.' }) : null,
    contactLine(doc));
  if (!signedBytes && data.online) waitForSignedCopy(doc);
  return panel;
}

function waitForSignedCopy(doc, tries = 0) {
  if (tries >= 20) return;
  setTimeout(async () => {
    try {
      const response = await fetch(`${API}/doc/${session.id}`, { cache: 'no-store' });
      const data = response.ok ? await response.json() : null;
      const pending = document.getElementById('pending-copy');
      if (data && data.signed && pending) {
        const bytes = await unseal(session.key, session.id, 'signed', data.signed);
        pending.replaceWith(el('p', {}, fileLink(bytes, `${KIND[doc.kind].name} ${doc.number} signed.pdf`, 'Download your signed copy', true)));
        return;
      }
    } catch {
      // try again below
    }
    waitForSignedCopy(doc, tries + 1);
  }, 15000);
}

async function render(data, options = {}) {
  for (const url of downloads) URL.revokeObjectURL(url);
  downloads = [];
  choiceListeners.length = 0;
  if (data.status === 'expired') {
    return notice('This estimate has expired',
      el('p', { text: data.expires ? `It was valid until ${prettyDay(new Date(Date.parse(data.expires) - 1000).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }))}.` : 'Its valid-until date has passed.' }),
      el('p', {}, 'We’re glad to prepare a current one. Reply to the email this link came in, or call ', phoneLink(), '.'));
  }
  if (data.status === 'withdrawn') {
    return notice('This agreement is no longer open',
      el('p', { text: 'It was replaced or withdrawn, so it can’t be accepted here.' }), help());
  }
  if (data.blob && !session.doc) session.doc = await openDocument(session.key, session.id, data.blob);
  const doc = session.doc;
  if (!doc) return notice('This agreement is no longer open', help());
  const kind = KIND[doc.kind];
  document.title = `${kind.name} ${doc.number} | ${(doc.business && doc.business.name) || 'Cornerstone Exterior Solutions'}`;
  const pdfBytes = doc.pdf ? fromBase64(doc.pdf) : null;
  if (data.status === 'accepted') {
    show(await acceptedPanel(doc, data, options), sheet(doc, pdfBytes, true));
    const done = document.getElementById('done');
    if (options.justNow && done) {
      done.focus({ preventScroll: true });
      done.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return undefined;
  }
  show(sheet(doc, pdfBytes), acceptPanel(doc), stickyBar(doc));
  return undefined;
}

async function start() {
  if (!window.crypto || !crypto.subtle || !window.fetch) {
    return notice('This browser can’t open the secure page',
      el('p', { text: 'Please open the link in a current browser, such as Safari, Chrome, Edge or Firefox.' }),
      el('p', {}, 'Or simply reply to our email saying you accept, or call ', phoneLink(), '.'));
  }
  const secret = parseFragment(window.location.hash);
  if (!secret) {
    return notice('Open this page from your email',
      el('p', { text: 'Your agreement opens with the full link in the email from Cornerstone Exterior Solutions. If the link was cut off, copy all of it into your browser.' }),
      help());
  }
  try {
    const keys = await derive(secret);
    session = { ...keys, doc: null };
    const response = await fetch(`${API}/doc/${session.id}`, { cache: 'no-store' });
    if (response.status === 404) {
      return notice('We couldn’t find this agreement',
        el('p', { text: 'The link may be incomplete or out of date.' }), help());
    }
    if (!response.ok) throw new Error('unavailable');
    return await render(await response.json());
  } catch {
    return notice('We couldn’t open this page',
      el('p', { text: 'Check your connection and try again.' }),
      el('p', {}, el('button', { class: 'button', type: 'button', text: 'Try again', onclick: () => window.location.reload() })),
      help());
  }
}

window.addEventListener('hashchange', () => window.location.reload());
start();
