// The search page: reads the form and the address, loads one catalogue list when
// it is first needed, runs the search in this browser and draws the result table.
// The only requests it makes are for the catalogue lists (same site, no cookies);
// the query never leaves the page.
import { DOMAINS, DOMAIN_KEYS, STACKS, STACK_LABELS, STACK_COLS } from './config.js';
import { makeTable } from './table.js';
import { goodElsewhere, searchDomain, searchStack, weakMatches } from './search.js';

// Addresses of the data files, worked out at build time. Nothing is fetched here.
const FILES = import.meta.glob('../../data/tools/ui-design/*.json', { query: '?url', import: 'default', eager: true });
const fileUrl = (name) => FILES[`../../data/tools/ui-design/${name}.json`];

const DEFAULTS = { q: '', domain: 'style', stack: 'react', n: 10 };
const ROW_CHOICES = [3, 10, 20];
const WEAK_ROWS = 3;
const LOOK_WAIT = 700; // ms after an unanswered search before the other lists are fetched: not while someone types

const $ = (id) => document.getElementById(id);
const form = $('ts-form');
if (form) start();

function start() {
  const input = $('ts-q');
  const stackSelect = $('ts-stack');
  const status = $('ts-status');
  const out = $('ts-out');
  const empty = $('ts-empty');
  const domainRadios = [...form.querySelectorAll('input[name="domain"]')];
  const rowRadios = [...form.querySelectorAll('input[name="n"]')];
  const sizes = JSON.parse($('ts-sizes').textContent);

  const tables = new Map(); // list name -> table
  const loading = new Map(); // list name -> promise
  let state = { ...DEFAULTS };
  let run = 0;
  let timer = 0;
  let looking = 0;

  // ---- the address ----
  // The search is kept after the "#" of the address (#q=...&domain=...). Browsers never send
  // that part to a site, so a linked or reloaded result does not carry the query to the server.
  // An address written the other way (?q=...&domain=...) is read too, so such a link still works.
  // Returns null when the "#" part is something else, such as the skip link's "#main".
  function readAddress() {
    const fromHash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const ours = ['q', 'domain', 'stack', 'n'].some((k) => fromHash.has(k));
    if (!ours && location.hash.length > 1) return null;
    const p = ours ? fromHash : new URLSearchParams(location.search);
    const s = { ...DEFAULTS };
    s.q = p.get('q') || '';
    const d = p.get('domain');
    if (d === 'stack' || DOMAIN_KEYS.includes(d)) s.domain = d;
    const st = p.get('stack');
    if (STACKS.includes(st)) {
      s.stack = st;
      if (!d) s.domain = 'stack';
    }
    const n = Number(p.get('n'));
    if (ROW_CHOICES.includes(n)) s.n = n;
    return s;
  }

  function addressFor(s) {
    const p = new URLSearchParams();
    if (s.q) p.set('q', s.q);
    if (s.q || s.domain !== DEFAULTS.domain) p.set('domain', s.domain);
    if (s.domain === 'stack') p.set('stack', s.stack);
    if (s.n !== DEFAULTS.n) p.set('n', String(s.n));
    const qs = p.toString();
    return qs ? `${location.pathname}#${qs}` : location.pathname;
  }

  function writeAddress(push) {
    const url = addressFor(state);
    if (url === `${location.pathname}${location.search}${location.hash}`) return;
    try {
      history[push ? 'pushState' : 'replaceState'](null, '', url);
    } catch {
      // Some browsers refuse many address changes in a short time. The search itself goes on.
    }
  }

  // ---- the form ----
  function showState() {
    input.value = state.q;
    for (const r of domainRadios) r.checked = r.value === state.domain;
    for (const r of rowRadios) r.checked = Number(r.value) === state.n;
    stackSelect.value = state.stack;
  }

  function readForm() {
    const d = domainRadios.find((r) => r.checked);
    const n = rowRadios.find((r) => r.checked);
    state = {
      q: input.value,
      domain: d ? d.value : DEFAULTS.domain,
      stack: STACKS.includes(stackSelect.value) ? stackSelect.value : DEFAULTS.stack,
      n: n ? Number(n.value) : DEFAULTS.n,
    };
  }

  const listName = (s) => (s.domain === 'stack' ? `stack-${s.stack}` : s.domain);
  const listLabel = (s) => (s.domain === 'stack' ? `${STACK_LABELS[s.stack]} guidelines` : DOMAINS[s.domain].label);

  function load(name) {
    if (tables.has(name)) return Promise.resolve(tables.get(name));
    if (!loading.has(name)) {
      const p = fetch(fileUrl(name), { credentials: 'omit' })
        .then((r) => {
          if (!r.ok) throw new Error(`status ${r.status}`);
          return r.json();
        })
        .then((payload) => {
          const t = makeTable(payload);
          tables.set(name, t);
          return t;
        })
        .finally(() => loading.delete(name));
      loading.set(name, p);
    }
    return loading.get(name);
  }

  async function search() {
    const mine = ++run;
    clearTimeout(looking);
    const s = { ...state };
    form.dataset.state = 'busy';
    if (!s.q.trim()) {
      out.replaceChildren();
      empty.hidden = false;
      status.textContent = '';
      form.dataset.state = 'empty';
      form.dataset.shown = '';
      return;
    }
    const name = listName(s);
    let table = tables.get(name);
    if (!table) {
      status.textContent = `Loading the ${listLabel(s)} list (${sizes[name] || '?'} KB).`;
      try {
        table = await load(name);
      } catch {
        if (mine !== run) return;
        out.replaceChildren();
        status.textContent = `The ${listLabel(s)} list could not be loaded. Check the connection and search again.`;
        form.dataset.state = 'error';
        return;
      }
      if (mine !== run) return;
    }
    const result = s.domain === 'stack' ? searchStack(table, s.q, s.stack, s.n) : searchDomain(table, s.q, s.domain, s.n);
    empty.hidden = true;
    draw(result, table, s);
    form.dataset.state = result.count ? 'results' : 'none';
    form.dataset.shown = `${name}|${s.q}`; // what the answer on screen belongs to
    delete form.dataset.looked;
    if (!result.count) looking = setTimeout(() => lookElsewhere(s, mine), LOOK_WAIT);
  }

  /** This list has no confident match. Does another one? The font list is large, so it is asked only if it is here. */
  async function lookElsewhere(s, mine) {
    const others = DOMAIN_KEYS.filter((d) => d !== s.domain && (d !== 'google-fonts' || tables.has(d)));
    const lists = await Promise.all(others.map((d) => load(d).catch(() => null)));
    const place = $('ts-elsewhere');
    if (mine !== run || !place) return;
    const those = (pick) => others.map((d, i) => [d, lists[i], lists[i] && pick(lists[i], d)]).filter(([, , id]) => id !== null && id !== undefined);
    const good = those((table, d) => goodElsewhere(table, s.q, d));
    // Several lists name their rows after the same products, so a weak match is offered once by name, from the first list that has it.
    const named = new Set();
    const once = ([d, table, id]) => { const name = table.cell(id, DOMAINS[d].show[0]).toLowerCase(); return !named.has(name) && named.add(name); };
    const found = good.length ? good : those((table, d) => weakMatches(table, s.q, d, null, 1)[0]?.id).filter(once).slice(0, 4);
    if (found.length) {
      const list = el('ul', { class: 'ts-near' });
      for (const [d, table, id] of found) {
        list.append(el('li', null, el('a', { href: addressFor({ ...s, domain: d }), 'data-ts-link': 'true' },
          el('strong', { text: DOMAINS[d].label }), el('span', { text: `: ${table.cell(id, DOMAINS[d].show[0])}` }))));
      }
      const title = good.length ? 'These lists do have a match' : 'Weak matches in other lists';
      place.append(el('p', { class: 'lbl', text: title }), list);
      status.textContent += ` ${title}: ${found.map(([d]) => DOMAINS[d].label).join(', ')}.`;
    }
    form.dataset.looked = String(found.length);
  }

  // ---- drawing ----
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === false || v === null || v === undefined) continue;
        if (k === 'class') node.className = v;
        else if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children) if (c !== null && c !== undefined) node.append(c);
    return node;
  }

  const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const CODE = /^(Code |GSAP Snippet|CSS Snippet|Import Code|Design System Variables|Implementation Checklist)/;
  const two = (n) => String(n).padStart(2, '0');
  const score = (x) => x.toFixed(2);

  function value(column, raw) {
    const v = raw === '' ? null : raw;
    if (v === null) return el('span', { class: 'ts-none', text: 'none' });
    if (HEX.test(v)) {
      const sw = el('span', { class: 'ts-swatch', 'aria-hidden': 'true' });
      sw.style.background = v;
      return el('span', { class: 'ts-hex' }, sw, el('span', { text: v.toUpperCase() }));
    }
    if (CODE.test(column)) return el('pre', { class: 'ts-code' }, el('code', { text: v }));
    if (column === 'Docs URL' && /^https:\/\/[^\s"<>]+$/.test(v)) {
      return el('a', { href: v, rel: 'noopener noreferrer', text: v.replace(/^https:\/\//, '') });
    }
    return document.createTextNode(v);
  }

  const columnLabel = (c) => c.replace(' ✓', '').replace(' (if applicable)', '');

  function draw(result, table, s) {
    const cfg = s.domain === 'stack' ? STACK_COLS : DOMAINS[s.domain];
    const label = listLabel(s);
    const parts = [];

    if (result.searchQuery && result.searchQuery !== s.q) {
      parts.push(el('p', { class: 'ts-as' },
        el('span', { class: 'lbl', text: 'Searched as ' }), el('span', { text: result.searchQuery })));
    }

    if (!result.count) {
      const weak = result.reason === 'low-confidence' ? weakMatches(table, s.q, s.domain, s.stack, WEAK_ROWS) : [];
      parts.push(none(result, s, label, weak, table, cfg));
      status.textContent = `No confident match in ${label}.${weak.length ? ` ${weak.length} weak ${weak.length === 1 ? 'match' : 'matches'} shown.` : ''}`;
      out.replaceChildren(...parts);
      return;
    }

    const byName = result.results[0].score === null;
    const caption = byName
      ? `${label} / found by name`
      : `${label} / ${result.count} shown of ${result.matched} ${result.matched === 1 ? 'row' : 'rows'} that hold a query word`;
    const cols = cfg.show;
    const tableEl = el('table', { class: 'sheet ts-table' });
    tableEl.append(el('caption', { text: caption }));
    tableEl.append(el('thead', null, el('tr', null,
      el('th', { scope: 'col', text: 'No.' }),
      ...cols.map((c) => el('th', { scope: 'col', text: columnLabel(c) })),
      el('th', { scope: 'col', text: 'Score' }),
      el('th', { scope: 'col' }, el('span', { class: 'vh', text: 'More' })),
    )));
    const body = el('tbody');
    result.results.forEach((r, i) => {
      const moreId = `ts-more-${i}`;
      const button = el('button', { type: 'button', class: 'ts-morebtn', 'aria-expanded': 'false', 'aria-controls': moreId },
        el('span', { 'aria-hidden': 'true', class: 'ts-morebtn__sign', text: '+' }),
        el('span', { text: ' More' }),
        el('span', { class: 'vh', text: ` about result ${i + 1}` }));
      const row = el('tr', { class: 'ts-row' },
        el('th', { scope: 'row', class: 'ts-no' },
          el('span', { class: 'ts-no__rank', text: two(i + 1) }),
          el('span', { class: 'ts-no__row', text: `row ${r.id + 1}` })),
        ...cols.map((c, ci) => el('td', { 'data-label': columnLabel(c), class: ci === 0 ? 'ts-lead' : null }, value(c, table.cell(r.id, c)))),
        el('td', { 'data-label': 'Score', class: 'ts-score' },
          r.score === null ? el('span', { text: 'by name' }) : el('span', { text: score(r.score) })),
        el('td', { class: 'ts-morecell' }, button),
      );
      const dl = el('dl', { class: 'ts-facts' });
      for (const c of cfg.more) {
        dl.append(el('div', null, el('dt', { text: columnLabel(c) }), el('dd', null, value(c, table.cell(r.id, c)))));
      }
      const more = el('tr', { class: 'ts-more', id: moreId, hidden: true },
        el('td', { colspan: String(cols.length + 3) }, dl));
      button.addEventListener('click', () => {
        const open = button.getAttribute('aria-expanded') === 'true';
        button.setAttribute('aria-expanded', String(!open));
        button.querySelector('.ts-morebtn__sign').textContent = open ? '+' : '-';
        more.hidden = open;
      });
      body.append(row, more);
    });
    tableEl.append(body);
    parts.push(el('div', { class: 'ts-scroll' }, tableEl));
    status.textContent = byName
      ? `1 result in ${label}, found by name.`
      : `${result.count} ${result.count === 1 ? 'result' : 'results'} in ${label}.`;
    out.replaceChildren(...parts);
  }

  /** The state where the tool gives no answer, with the reason in plain words. */
  function none(result, s, label, weak, table, cfg) {
    const box = el('div', { class: 'ts-abstain' });
    box.append(el('p', { class: 'stamp stamp--prototype ts-abstain__stamp', text: 'No confident match' }));
    const say = (t) => box.append(el('p', { class: 'ts-abstain__why', text: t }));

    if (result.reason === 'cross-domain-redirect' && result.redirect) {
      const target = result.redirect.domain;
      say(`This name is no longer kept under ${label}. It moved to another list.`);
      if (DOMAIN_KEYS.includes(target)) {
        const next = { ...s, q: result.redirect.id, domain: target };
        box.append(el('p', null, el('a', { href: addressFor(next), 'data-ts-link': 'true', text: `Open it in ${DOMAINS[target].label}` })));
      }
    } else if (result.reason === 'unsupported-library') {
      say('The icon list holds Phosphor icon names only. A query that asks for Lucide gets no answer, so that no icon is passed off under the wrong name.');
    } else if (result.reason === 'empty-data') {
      say('The query asks for an older version of this stack, and the catalogue holds no rows for it.');
    } else if (result.topScore <= 0) {
      say(`None of the words in the query appear in the ${label} list.`);
    } else {
      say(`Nothing in the ${label} list is close enough to call a match.`);
    }
    if (weak.length) box.append(weakTable(weak, label, table, cfg));
    if (['low-confidence', 'empty-data'].includes(result.reason)) box.append(el('div', { class: 'ts-near__wrap', id: 'ts-elsewhere' }));
    if (result.suggestions && result.suggestions.length) {
      const list = el('ul', { class: 'ts-near' });
      for (const word of result.suggestions) {
        list.append(el('li', null, el('a', { href: addressFor({ ...s, q: word }), 'data-ts-link': 'true', text: word })));
      }
      box.append(el('div', { class: 'ts-near__wrap' },
        el('p', { class: 'lbl', text: s.domain === 'landing' ? 'Near names in this list' : 'Near words in this list' }), list));
    }
    say('Try fewer or plainer words, or pick another list.');
    return box;
  }

  /** The nearest rows, kept apart from real results: no rank, and the word Weak on every one. */
  function weakTable(weak, label, table, cfg) {
    const tableEl = el('table', { class: 'sheet ts-table ts-weak' },
      el('caption', { text: `Weak matches in ${label} / the tool does not count these as results` }),
      el('thead', null, el('tr', null,
        el('th', { scope: 'col' }, el('span', { class: 'vh', text: 'Match' })),
        ...cfg.show.map((c) => el('th', { scope: 'col', text: columnLabel(c) })))));
    tableEl.append(el('tbody', null, ...weak.map((r) => el('tr', { class: 'ts-weak__row' },
      el('th', { scope: 'row', class: 'ts-no' }, el('span', { class: 'ts-weak__tag', text: 'Weak' }), el('span', { class: 'ts-no__row', text: `row ${r.id + 1}` })),
      ...cfg.show.map((c, i) => el('td', { 'data-label': columnLabel(c), class: i === 0 ? 'ts-lead' : null }, value(c, table.cell(r.id, c))))))));
    return el('div', { class: 'ts-scroll ts-weak__wrap' }, tableEl);
  }

  // ---- events ----
  function changed(push) {
    readForm();
    writeAddress(push);
    search();
  }

  // After a deliberate search (Enter, the button, an example) bring the answer into view
  // if it sits below the screen. Typing never moves the page.
  function reveal() {
    const top = status.getBoundingClientRect().top;
    if (top > window.innerHeight * 0.6) window.scrollTo(0, window.scrollY + top - 12);
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(timer);
    readForm();
    writeAddress(true);
    search().then(reveal);
  });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => changed(false), 140);
  });
  for (const r of [...domainRadios, ...rowRadios]) r.addEventListener('change', () => changed(true));
  stackSelect.addEventListener('change', () => {
    const stackRadio = domainRadios.find((r) => r.value === 'stack');
    if (stackRadio) stackRadio.checked = true;
    changed(true);
  });
  // Example links and the "moved" link change the search without loading the page again.
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[data-ts-link]') : null;
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    history.pushState(null, '', a.getAttribute('href'));
    state = readAddress() || { ...DEFAULTS };
    showState();
    input.focus({ preventScroll: true });
    search().then(reveal);
  });
  const fromAddress = () => {
    const next = readAddress();
    if (!next || JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    showState();
    search();
  };
  window.addEventListener('popstate', fromAddress);
  window.addEventListener('hashchange', fromAddress);

  state = readAddress() || { ...DEFAULTS };
  showState();
  form.dataset.ready = 'true';
  search();
}
