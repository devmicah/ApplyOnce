// ApplyOnce content script. Injected only when you click the extension, into
// the current tab (all frames). It never runs on pages you haven't activated.
//
// Supported field types:
//   text / textarea / select / radio / checkbox / checkbox group   (native HTML)
//   combo    — custom dropdowns: ARIA comboboxes (React-Select on Greenhouse,
//              Ashby & SmartRecruiters autocompletes) and listbox buttons (Workday)
//   buttons  — toggle-button groups using aria-pressed (Ashby Yes/No)
//   resume   — file inputs that ask for a resume/CV
(() => {
  if (window.__jobFill) return;

  const KEY = self.JF_STORE_KEY;
  const RESUME_KEY = self.JF_RESUME_KEY;
  const DATA_KEY = self.JF_RESUME_DATA_KEY;
  const norm = self.JF_norm;
  const PROFILE = self.JF_PROFILE_FIELDS;
  const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file', 'password', 'search', 'range', 'color']);
  const FIELD_SEL = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]):not([aria-hidden=true]), select, textarea';
  const SUBMIT_RE = /^(submit|apply|send|next|continue|save|review|finish)\b/i;
  const NEGATIONS = new Set(['not', 'never', 'no', 'cannot', 'don', 'doesn', 'didn', 'won', 'isn', 'aren', 'haven', 'hasn', 'without']);
  const PLACEHOLDER_RE = /^(select|choose|please select|start typing|search|type to search|--|—|none selected)\b|^\.\.\.$/i;
  const NO_RESULTS_RE = /^(loading|searching|no (options|results|matches)|no .* found|type to search)/i;
  const MAX_LEARN_LEN = 300;
  const FUZZY_MIN = 0.8;
  const MAX_RESUME_BYTES = 5 * 1024 * 1024;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // After the extension is reloaded or updated, copies of this script left in
  // open tabs are cut off from Chrome (chrome.runtime disappears). Check before
  // touching extension APIs, and quietly stop listening if we've been orphaned.
  const alive = () => { try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };

  let active = false;
  let running = false;
  let settings = { autoLearn: true };
  let lastLearnAt = 0;

  // ---------- storage ----------
  async function load() {
    const stored = (await chrome.storage.local.get(KEY))[KEY] || {};
    const data = self.JF_emptyData();
    Object.assign(data.settings, stored.settings);
    Object.assign(data.profile, stored.profile);
    Object.assign(data.answers, stored.answers);
    settings = data.settings;
    return data;
  }

  // ---------- DOM helpers (shadow-DOM aware) ----------
  function deepQueryAll(root, sel, out = []) {
    root.querySelectorAll(sel).forEach((el) => out.push(el));
    root.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) deepQueryAll(el.shadowRoot, sel, out); });
    return out;
  }

  // parentElement, but hops from a shadow root up to its host element.
  function parentOf(n) {
    if (!n) return null;
    if (n.parentElement) return n.parentElement;
    const root = n.getRootNode && n.getRootNode();
    return root && root.host ? root.host : null;
  }

  function containsDeep(a, n) {
    for (; n; n = parentOf(n)) if (n === a) return true;
    return false;
  }

  function isVisible(el) {
    if (!el || !el.getClientRects || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  function hasField(node) {
    return node.matches(FIELD_SEL) || !!node.querySelector(FIELD_SEL);
  }

  function cleanText(node) {
    if (!node) return '';
    const clone = node.cloneNode(true);
    clone.querySelectorAll('select, option, input, textarea, script, style, button, svg, noscript').forEach((n) => n.remove());
    return clone.textContent.replace(/\s+/g, ' ').replace(/\s*\*+\s*$/, '').trim();
  }

  function byId(el, id) {
    const root = el.getRootNode();
    return (root.getElementById && root.getElementById(id)) || document.getElementById(id);
  }

  function ariaText(el) {
    const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    const t = ids.map((id) => cleanText(byId(el, id))).filter(Boolean).join(' ');
    return t || (el.getAttribute('aria-label') || '').trim();
  }

  function countFields(node) {
    return node.querySelectorAll(FIELD_SEL).length + (node.matches(FIELD_SEL) ? 1 : 0);
  }

  // Look for the question text near a field: previous siblings first, then
  // the wrapper's own text, walking up until the wrapper holds other fields.
  function contextText(node, ownCount, isGroup) {
    let cur = node;
    for (let depth = 0; depth < 6 && cur && cur !== document.body; depth++) {
      let sib = cur.previousElementSibling;
      for (let n = 0; sib && n < 3; n++, sib = sib.previousElementSibling) {
        if (hasField(sib)) break;
        const t = cleanText(sib);
        if (t && t.length <= 250) return t;
      }
      const parent = parentOf(cur);
      if (!parent || !parent.querySelectorAll || countFields(parent) > ownCount) return '';
      if (!isGroup) {
        const t = cleanText(parent);
        if (t && t.length <= 250) return t;
      }
      cur = parent;
    }
    return '';
  }

  // Question text that sits inside a group's wrapper, before the options.
  function leadingText(box, els) {
    for (const child of box.children) {
      if (els.some((e) => containsDeep(child, e)) || hasField(child)) return '';
      const t = cleanText(child);
      if (t && t.length <= 250) return t;
    }
    return '';
  }

  function commonAncestor(els) {
    let a = parentOf(els[0]);
    while (a && !els.every((e) => containsDeep(a, e))) a = parentOf(a);
    return a || document.body;
  }

  function optionLabel(el) {
    const l = el.labels && el.labels[0];
    return (l && cleanText(l)) || ariaText(el) ||
      (el.nextSibling && el.nextSibling.textContent || '').trim() ||
      cleanText(el.parentElement).slice(0, 120) || el.value;
  }

  function fieldQuestion(els, kind) {
    const el = els[0];
    if (kind === 'radio' || kind === 'checkboxGroup' || kind === 'buttons') {
      const fs = el.closest('fieldset');
      const legend = fs && fs.querySelector('legend');
      if (legend && cleanText(legend)) return cleanText(legend);
      const rg = el.closest('[role=radiogroup],[role=group]');
      if (rg && ariaText(rg)) return ariaText(rg);
      const box = commonAncestor(els);
      return leadingText(box, els) || contextText(box, Math.max(els.length, 1), true);
    }
    const label = el.labels && [...el.labels].map(cleanText).find(Boolean);
    return label || ariaText(el) || contextText(el, 1, false) ||
      el.placeholder || el.title || el.name || el.id || '';
  }

  function selectOptions(sel) {
    return [...sel.options]
      .filter((o) => !isPlaceholderOption(o))
      .map((o) => ({ label: o.text.trim(), value: o.value, ref: o }));
  }

  function isPlaceholderOption(o) {
    return !o || o.value === '' || PLACEHOLDER_RE.test(o.text.trim());
  }

  // Native <select> hidden behind a select2 / chosen / selectize widget.
  function isEnhancedSelect(sel) {
    const sib = sel.nextElementSibling;
    return !!(sib && /select2|chosen|selectize|choices/.test(String(sib.className))) ||
      /choices|selectize/.test(String(sel.parentElement && sel.parentElement.className));
  }

  function profileKeyFor(el, key, kind) {
    if (kind !== 'text' && kind !== 'select' && kind !== 'combo') return null;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
    for (const f of PROFILE) if (f.ac.some((a) => ac.includes(a))) return f.key;
    if (key.split(' ').length <= 6) {
      for (const f of PROFILE) if (f.re.test(key)) return f.key;
      if (el.type === 'email' && /e ?mail/.test(key)) return 'email';
      if (el.type === 'tel' && /phone|mobile/.test(key)) return 'phone';
    }
    return null;
  }

  function makeField(kind, els) {
    const el = els[0];
    const question = fieldQuestion(els, kind).slice(0, 250);
    const key = norm(question);
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    const blocked = !key || self.JF_SENSITIVE.test(key) || /cc-|one-time-code|new-password|current-password/.test(ac) ||
      (kind === 'checkbox' && self.JF_CONSENT.test(key));
    let options = null;
    if (kind === 'select') options = selectOptions(el);
    if (kind === 'radio' || kind === 'checkboxGroup') options = els.map((e) => ({ label: optionLabel(e), value: e.value, ref: e }));
    if (kind === 'buttons') options = els.map((b) => ({ label: cleanText(b) || b.getAttribute('aria-label') || '', value: b.getAttribute('data-option') || '', ref: b }));
    let nearPhone = false;
    if (el.type !== 'tel') {
      let n = el;
      for (let i = 0; i < 3 && n && !nearPhone; i++) { n = parentOf(n); nearPhone = !!(n && n.querySelector && n.querySelector('input[type=tel]')) && countFields(n) <= 3; }
    }
    const labelEls = [...(el.labels || [])];
    const fsLegend = (kind === 'radio' || kind === 'checkboxGroup') && el.closest('fieldset') && el.closest('fieldset').querySelector('legend');
    if (fsLegend) labelEls.push(fsLegend);
    (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).forEach((id) => { const n = byId(el, id); if (n) labelEls.push(n); });
    const required = els.some((e) => e.required || e.getAttribute('aria-required') === 'true') ||
      labelEls.some((l) => /[*✱]|\(required\)/i.test(l.textContent || '') || /required/i.test(String(l.className || '')));
    return { kind, els, question, key, blocked, options, nearPhone, required, profileKey: blocked ? null : profileKeyFor(el, key, kind) };
  }

  function collectFields() {
    const raw = [];
    const groups = new Map(); // form -> Map(type|name -> els)
    const seen = new Set();
    for (const el of deepQueryAll(document, 'input, select, textarea, [role=combobox], [aria-haspopup=listbox], button.iti__selected-country')) {
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-hidden') === 'true') continue;
      const tag = el.tagName;
      const type = (el.type || '').toLowerCase();
      const isInput = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';

      // Custom dropdowns
      if (tag === 'INPUT' && el.getAttribute('role') === 'combobox') {
        if (isVisible(el)) raw.push(['combo', [el]]);
        continue;
      }
      if (!isInput) {
        if (el.querySelector('input') || !isVisible(el)) continue; // wrapper of an input combobox
        raw.push(['combo', [el]]);
        continue;
      }

      if (SKIP_TYPES.has(type)) continue; // file inputs are handled by the resume logic
      if (tag === 'SELECT' && el.multiple) continue;
      if (type === 'radio' || type === 'checkbox') {
        if (!el.name) { if (type === 'checkbox') raw.push([type, [el]]); continue; }
        const scope = el.form || el.getRootNode();
        if (!groups.has(scope)) groups.set(scope, new Map());
        const g = groups.get(scope), gk = type + '|' + el.name;
        if (!g.has(gk)) g.set(gk, []);
        g.get(gk).push(el);
      } else {
        if (el.readOnly) continue;
        if (!isVisible(el) && !(tag === 'SELECT' && isEnhancedSelect(el))) continue;
        raw.push([tag === 'SELECT' ? 'select' : tag === 'TEXTAREA' ? 'textarea' : 'text', [el]]);
      }
    }
    for (const g of groups.values()) {
      for (const [gk, els] of g) {
        const type = gk.split('|')[0];
        raw.push([type === 'radio' ? 'radio' : els.length > 1 ? 'checkboxGroup' : 'checkbox', els]);
      }
    }
    // Toggle-button groups (e.g. Ashby Yes / No)
    const btnGroups = new Map();
    for (const b of deepQueryAll(document, 'button[aria-pressed], [role=button][aria-pressed]')) {
      if (!isVisible(b) || cleanText(b).length > 40) continue;
      const p = parentOf(b);
      if (!btnGroups.has(p)) btnGroups.set(p, []);
      btnGroups.get(p).push(b);
    }
    for (const els of btnGroups.values()) if (els.length >= 2 && els.length <= 6) raw.push(['buttons', els]);

    return raw
      .filter(([kind, els]) => !['radio', 'checkbox', 'checkboxGroup'].includes(kind) ||
        els.some((e) => isVisible(e) || (e.labels && e.labels[0] && isVisible(e.labels[0]))))
      .map(([kind, els]) => makeField(kind, els));
  }

  // A question that appears more than once (e.g. "Company" in each job
  // history block) is ambiguous: we neither learn nor fill it.
  function duplicateKeys(fields) {
    const counts = {};
    for (const f of fields) counts[f.key] = (counts[f.key] || 0) + 1;
    return new Set(Object.keys(counts).filter((k) => counts[k] > 1));
  }

  // ---------- custom dropdowns ----------
  function fire(node, type, Ctor = MouseEvent, extra = {}) {
    node.dispatchEvent(new Ctor(type, Object.assign({ bubbles: true, cancelable: true, composed: true, view: window, button: 0 }, extra)));
  }

  // Full pointer sequence. Some widgets open on mousedown (React-Select),
  // some on mouseup (Greenhouse's wrapper), some on click (Workday).
  function clickLike(node) {
    fire(node, 'pointerdown', PointerEvent);
    fire(node, 'mousedown');
    fire(node, 'pointerup', PointerEvent);
    fire(node, 'mouseup');
    fire(node, 'click');
  }

  function key(node, k) {
    fire(node, 'keydown', KeyboardEvent, { key: k, code: k });
    fire(node, 'keyup', KeyboardEvent, { key: k, code: k });
  }

  function typeText(el, text) {
    if (el.focus) el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, text);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
    fire(el, 'keyup', KeyboardEvent, { key: text.slice(-1) || 'Backspace' });
  }

  function findListbox(el) {
    const ids = [el.getAttribute('aria-controls'), el.getAttribute('aria-owns'),
      parentOf(el) && parentOf(el).getAttribute && parentOf(el).getAttribute('aria-owns')]
      .filter(Boolean).join(' ').split(/\s+/).filter(Boolean);
    for (const id of ids) {
      const n = byId(el, id);
      if (n && isVisible(n)) return n.matches('[role=listbox]') ? n : (n.querySelector('[role=listbox]') || n);
    }
    // Otherwise: the visible listbox closest to the field (menus are often portaled to <body>).
    const r = el.getBoundingClientRect();
    const root = el.getRootNode();
    const lists = [...(root !== document && root.querySelectorAll ? root.querySelectorAll('[role=listbox]') : []), ...deepQueryAll(document, '[role=listbox]')];
    let best = null, bestD = Infinity;
    for (const lb of lists) {
      if (!isVisible(lb) || containsDeep(lb, el)) continue;
      const b = lb.getBoundingClientRect();
      const d = Math.abs(b.top - r.bottom) + Math.abs(b.left - r.left) * 0.2;
      if (d < bestD) { bestD = d; best = lb; }
    }
    return bestD < 600 ? best : null;
  }

  function currentOptions(el) {
    let nodes = [];
    const lb = findListbox(el);
    if (lb) nodes = [...lb.querySelectorAll('[role=option]')];
    if (!nodes.length) { // non-ARIA suggestion lists next to the input (e.g. Lever location)
      let p = el;
      for (let i = 0; i < 3 && p; i++) {
        p = parentOf(p);
        const c = p && p.querySelector && p.querySelector('[class*=dropdown-results], [class*=suggestions], [class*=autocomplete-results]');
        if (c && isVisible(c)) { nodes = [...c.children]; break; }
      }
    }
    return nodes
      .filter((n) => isVisible(n) && n.getAttribute('aria-disabled') !== 'true')
      .map((n) => ({ label: cleanText(n), value: n.getAttribute('data-value') || '', ref: n }))
      .filter((o) => o.label && !NO_RESULTS_RE.test(o.label));
  }

  async function waitOptions(el, timeout) {
    const t0 = Date.now();
    let last = [];
    while (Date.now() - t0 < timeout) {
      const cur = currentOptions(el);
      if (cur.length && cur.length === last.length && cur.every((o, i) => o.ref === last[i].ref)) return cur;
      last = cur;
      await sleep(120);
    }
    return last;
  }

  const isExpanded = (el) => el.getAttribute('aria-expanded') === 'true';

  async function openCombo(el) {
    if (isExpanded(el)) return;
    clickLike(el);
    await sleep(150);
    if (isExpanded(el) || currentOptions(el).length) return;
    if (el.focus) el.focus();
    key(el, 'ArrowDown');
    await sleep(150);
  }

  async function closeCombo(el, typed) {
    if (typed && el.tagName === 'INPUT') typeText(el, '');
    key(el, 'Escape');
    await sleep(60);
  }

  function readComboValue(el) {
    if (el.tagName === 'INPUT') {
      let p = el;
      for (let i = 0; i < 4 && p; i++) {
        p = parentOf(p);
        if (!p || !p.querySelector) break;
        const multi = [...p.querySelectorAll('[class*=multi-value__label], [class*=multiValue] [class*=label]')].map(cleanText).filter(Boolean);
        if (multi.length) return multi;
        const single = p.querySelector('[class*=single-value], [class*=singleValue]');
        if (single) return cleanText(single);
        if (countFields(p) > 2) break;
      }
      const v = el.value.trim();
      return PLACEHOLDER_RE.test(v) ? '' : v;
    }
    let t = cleanText(el) || el.getAttribute('aria-valuetext') || '';
    if (!t && /iti__selected-country/.test(String(el.className))) t = el.getAttribute('title') || el.getAttribute('aria-label') || '';
    return PLACEHOLDER_RE.test(t) || /^select (a )?country/i.test(t) ? '' : t;
  }

  async function pickComboOption(el, value) {
    await openCombo(el);
    let opts = await waitOptions(el, 700);
    let m = opts.length ? (matchOption(opts, value) || rangeOption(opts, value)) : null;
    let typed = false;
    if (!m && el.tagName === 'INPUT') { // type to filter / trigger async search
      const queries = [value];
      if (value.includes(',')) queries.push(value.split(',')[0]);
      for (const q of queries) {
        typeText(el, q);
        typed = true;
        opts = await waitOptions(el, 2500);
        m = matchOption(opts, value) || approxOption(opts, value);
        if (m) break;
      }
    }
    if (!m) { await closeCombo(el, typed); return null; }
    m.ref.scrollIntoView({ block: 'nearest' });
    clickLike(m.ref);
    await sleep(200);
    if (isExpanded(el) && el.tagName !== 'INPUT') key(el, 'Escape');
    return { approx: !!m.approx };
  }

  async function fillCombo(f, value) {
    const el = f.els[0];
    const wants = (Array.isArray(value) ? value : [value]).map(String).filter(Boolean);
    let approx = false, done = 0;
    for (const v of wants) {
      const r = await pickComboOption(el, v);
      if (!r) break;
      done++;
      approx = approx || r.approx;
    }
    if (!done) return null;
    const now = readComboValue(el);
    return (Array.isArray(now) ? now.length : now) ? { el, approx } : null;
  }

  // ---------- reading values ----------
  function readValue(f) {
    const el = f.els[0];
    switch (f.kind) {
      case 'text': case 'textarea': return el.value.trim();
      case 'select': {
        const o = el.options[el.selectedIndex];
        return isPlaceholderOption(o) ? '' : o.text.trim();
      }
      case 'radio': { const o = f.options.find((o) => o.ref.checked); return o ? o.label : ''; }
      case 'checkbox': return el.checked;
      case 'checkboxGroup': { const v = f.options.filter((o) => o.ref.checked).map((o) => o.label); return v.length ? v : ''; }
      case 'buttons': { const o = f.options.find((o) => o.ref.getAttribute('aria-pressed') === 'true'); return o ? o.label : ''; }
      case 'combo': { const v = readComboValue(el); return Array.isArray(v) && !v.length ? '' : v; }
    }
    return '';
  }

  function isEmpty(f) {
    const v = readValue(f);
    return f.kind === 'checkbox' ? !v : v === '' || v == null;
  }

  // ---------- matching ----------
  const kindGroup = (k) => ({ text: 't', textarea: 't', select: 'o', radio: 'o', combo: 'o', buttons: 'o', checkbox: 'b', checkboxGroup: 'g' })[k];
  function compatible(a, b) {
    const ga = kindGroup(a), gb = kindGroup(b);
    return ga === gb || (ga !== 'b' && ga !== 'g' && gb !== 'b' && gb !== 'g');
  }

  // Collapse common paraphrases so "employed by the U.S." ~ "worked for the United States".
  const SYNONYMS = [
    [/\b(united states of america|united states|u s a|usa|u s)\b/g, 'us'],
    [/\b(have|has) been employed (by|with|at)\b/g, '$1 worked for'],
    [/\b(been employed|employed) (by|with|at)\b/g, 'worked for'],
    [/\bworked (at|with)\b/g, 'worked for'],
    [/\bauthorised\b/g, 'authorized'],
    [/\bneed\b/g, 'require'],
    [/\b(the|a|an|currently|ever)\b/g, ' '],
  ];
  function canon(k) {
    for (const [re, rep] of SYNONYMS) k = k.replace(re, rep);
    return k.replace(/\s+/g, ' ').trim();
  }

  function similarity(a, b) {
    const ta = canon(a).split(' '), tb = canon(b).split(' ');
    const sa = new Set(ta), sb = new Set(tb);
    const neg = (s) => [...s].filter((t) => NEGATIONS.has(t)).sort().join();
    const nums = (s) => [...s].filter((t) => /\d/.test(t)).sort().join();
    if (neg(sa) !== neg(sb) || nums(sa) !== nums(sb)) return 0;
    let inter = 0;
    for (const t of sa) if (sb.has(t)) inter++;
    return inter / (sa.size + sb.size - inter);
  }

  function profileValue(profile, key) {
    if (profile[key]) return profile[key];
    if (key === 'fullName' && profile.firstName && profile.lastName) return profile.firstName + ' ' + profile.lastName;
    if (key === 'firstName' && profile.fullName) return profile.fullName.split(' ')[0];
    if (key === 'lastName' && profile.fullName && profile.fullName.includes(' ')) return profile.fullName.split(' ').slice(1).join(' ');
    if (key === 'location' && profile.city) return [profile.city, profile.state].filter(Boolean).join(', ');
    if (key === 'city' && profile.location) return profile.location.split(',')[0].trim();
    return '';
  }

  function findAnswer(f, data, rd, ctx = {}) {
    if (f.profileKey && !(f.nearPhone && f.profileKey === 'country')) {
      const v = profileValue(data.profile, f.profileKey);
      return v ? { value: v, fuzzy: false } : null;
    }
    const exact = data.answers[f.key];
    if (exact && compatible(exact.kind, f.kind)) return { value: exact.value, fuzzy: false };
    // Same question, different wording ("Can you legally work in the US?")
    const sameMeaning = self.JF_intentAnswer && self.JF_intentAnswer(f, data.answers);
    if (sameMeaning) return Object.assign({ src: 'intent' }, sameMeaning);
    // Worked out from context (company you're applying to, phone, resume)
    const inferred = self.JF_infer && self.JF_infer(f, Object.assign({ profile: data.profile, rd }, ctx));
    if (inferred) return Object.assign({ fuzzy: false, src: 'context' }, inferred);
    const fromResume = rd && resumeAnswer(f, rd);
    if (fromResume) return Object.assign({ fuzzy: false, src: 'resume' }, fromResume);
    if (self.JF_isCompanyQuestion && self.JF_isCompanyQuestion(f)) return null; // never guess across companies
    if (f.kind === 'textarea') return null; // long answers: exact matches only
    let best = null, bestScore = 0;
    for (const [k, a] of Object.entries(data.answers)) {
      if (!compatible(a.kind, f.kind)) continue;
      const s = similarity(f.key, k);
      if (s > bestScore) { bestScore = s; best = a; }
    }
    return bestScore >= FUZZY_MIN ? { value: best.value, fuzzy: true } : null;
  }

  function matchOption(options, stored) {
    let s = norm(stored);
    if (s === 'true' || s === 'y') s = 'yes';
    if (s === 'false' || s === 'n') s = 'no';
    if (!s) return null;
    let c = options.filter((o) => norm(o.label) === s || norm(o.value) === s);
    if (c.length === 1) return c[0];
    // Ignore trailing codes, e.g. "United States +1" (Greenhouse country picker).
    c = options.filter((o) => norm(o.label).replace(/( \d+)+$/, '') === s);
    if (c.length === 1) return c[0];
    c = options.filter((o) => { const l = norm(o.label); return l && (l.startsWith(s + ' ') || s.startsWith(l + ' ')); });
    return c.length === 1 ? c[0] : null;
  }

  // For search results ("San Francisco, CA" → "San Francisco, California, United States"):
  // every word of the saved answer must start a word in the option. Takes the
  // top-ranked hit and flags it for review.
  function approxOption(options, stored) {
    const words = norm(stored).split(' ').filter(Boolean);
    if (!words.length) return null;
    const hit = options.find((o) => {
      const ow = norm(o.label).split(' ');
      return words.every((w) => ow.some((x) => x.startsWith(w)));
    });
    return hit ? Object.assign({}, hit, { approx: true }) : null;
  }

  // ---------- writing values (framework-safe: React, Vue, Angular) ----------
  function setNativeValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    el.dispatchEvent(new FocusEvent('blur'));
  }

  function check(el) {
    if (el.checked) return;
    el.click();
    if (!el.checked) { el.checked = true; el.dispatchEvent(new Event('change', { bubbles: true })); }
  }

  // Try the answer, then its alternatives ("B.S." → "Bachelor of Science" → "Bachelor's Degree").
  function pick(options, cands) {
    for (let i = 0; i < cands.length; i++) {
      const c = Array.isArray(cands[i]) ? cands[i][0] : cands[i];
      const o = matchOption(options, c) || rangeOption(options, c);
      if (o) return { o, approx: i > 0 || !!o.approx };
    }
    return null;
  }

  async function applyValue(f, value, alts = []) {
    const el = f.els[0];
    const cands = [value, ...(alts || [])].filter((v) => v !== '' && v != null);
    switch (f.kind) {
      case 'text': case 'textarea':
        if (typeof value !== 'string') return null;
        setNativeValue(el, value);
        return el.value !== '' ? { el } : null;
      case 'select': {
        const p = pick(f.options, cands);
        if (!p) return null;
        setNativeValue(el, p.o.value);
        return { el, approx: p.approx };
      }
      case 'radio': {
        const p = pick(f.options, cands);
        if (!p) return null;
        check(p.o.ref);
        return { el: p.o.ref, approx: p.approx };
      }
      case 'checkbox': {
        if (!(value === true || /^(yes|true)$/i.test(String(value)))) return null;
        check(el);
        return { el };
      }
      case 'checkboxGroup': {
        const wanted = (Array.isArray(value) ? value : [value]).map((v) => matchOption(f.options, v)).filter(Boolean);
        if (!wanted.length) return null;
        wanted.forEach((o) => check(o.ref));
        return { el: wanted[0].ref };
      }
      case 'buttons': {
        const p = pick(f.options, cands);
        if (!p) return null;
        clickLike(p.o.ref);
        await sleep(50);
        return p.o.ref.getAttribute('aria-pressed') === 'true' ? { el: p.o.ref, approx: p.approx } : null;
      }
      case 'combo': {
        if (Array.isArray(value)) return fillCombo(f, value);
        for (let i = 0; i < cands.length; i++) {
          const r = await fillCombo(f, String(cands[i]));
          if (r) return Object.assign(r, { approx: r.approx || i > 0 });
        }
        return null;
      }
    }
    return null;
  }

  // ---------- resume ----------
  const IMAGE_ONLY = (accept) => !!accept && accept.split(',').every((a) => /image|\.(png|jpe?g|gif|bmp|webp|tiff?|jfif|heic|svg)$/i.test(a.trim()));

  function fileContext(input) {
    const own = [input.id, input.name, input.getAttribute('aria-label'), input.getAttribute('data-automation-id'),
      input.labels && [...input.labels].map(cleanText).join(' ')].filter(Boolean).join(' ');
    let ctx = norm(own);
    let n = input;
    for (let i = 0; i < 7; i++) {
      n = parentOf(n);
      if (!n || n === document.body || n === document.documentElement) break;
      if (n.querySelectorAll && deepQueryAll(n, FIELD_SEL).length > 1) break; // wrapper shared with other fields
      const t = cleanText(n);
      if (t.length > 300) break;
      ctx += ' ' + norm(t);
    }
    return ctx;
  }

  function resumeInputs() {
    const files = deepQueryAll(document, 'input[type=file]').filter((i) => !i.disabled && !IMAGE_ONLY(i.accept));
    const RESUME = /resume|\bcv\b|curriculum/;
    const OTHER = /cover letter|transcript|portfolio|writing sample|photo|picture|avatar|headshot|certificat|identification|work sample/;
    const AUTOFILL = /autofill|auto fill|autocomplete|easy apply|apply with|import from|parse/;
    const out = [];
    for (const input of files) {
      const c = fileContext(input);
      if (AUTOFILL.test(c)) continue; // "autofill from resume" importers — not the real field
      const r = c.search(RESUME), o = c.search(OTHER);
      if (r >= 0 && (o < 0 || r < o)) out.push({ input, approx: false, ctx: c });
    }
    if (!out.length && files.length === 1) {
      const c = fileContext(files[0]);
      if (!OTHER.test(c) && !AUTOFILL.test(c)) out.push({ input: files[0], approx: true, ctx: c });
    }
    return out;
  }

  function dataUrlToFile(r) {
    const bin = atob(r.dataUrl.split(',')[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], r.name, { type: r.type || 'application/octet-stream', lastModified: r.updatedAt || Date.now() });
  }

  const attached = new WeakSet();
  async function attachResume() {
    const stored = (await chrome.storage.local.get(RESUME_KEY))[RESUME_KEY];
    if (!stored || !stored.dataUrl) return null;
    const c = resumeInputs()[0];
    if (!c || attached.has(c.input)) return null;
    // Already has a file, or the page already shows our file name.
    if ((c.input.files && c.input.files.length) || c.ctx.includes(norm(stored.name.replace(/\.[^.]+$/, '')))) return null;
    const dt = new DataTransfer();
    dt.items.add(dataUrlToFile(stored));
    c.input.files = dt.files;
    c.input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    c.input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    attached.add(c.input);
    highlight(c.input, c.approx);
    return { approx: c.approx };
  }

  async function saveResumeFromPage() {
    if ((await chrome.storage.local.get(RESUME_KEY))[RESUME_KEY]) return false; // never replace silently
    const c = resumeInputs().find((c) => !c.approx && c.input.files && c.input.files[0]);
    const f = c && c.input.files[0];
    if (!f || f.size > MAX_RESUME_BYTES || !/\.(pdf|docx?|rtf|txt|odt|pages)$/i.test(f.name)) return false;
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
    await chrome.storage.local.set({ [RESUME_KEY]: { name: f.name, type: f.type, size: f.size, dataUrl, updatedAt: Date.now() } });
    return true;
  }

  // ---------- highlighting ----------
  function highlightTarget(el) {
    if (el.type === 'radio' || el.type === 'checkbox') return (el.labels && el.labels[0]) || el.parentElement;
    let t = el;
    for (let i = 0; i < 5 && t && (!isVisible(t) || t.getBoundingClientRect().width < 40); i++) t = parentOf(t);
    return t || el;
  }

  function highlight(el, fuzzy) {
    const target = highlightTarget(el);
    if (!target || !target.style) return;
    const prev = { outline: target.style.outline, offset: target.style.outlineOffset };
    // Solid carbon blue = from your answers; dashed amber = a best guess to check.
    target.style.outline = fuzzy ? '2px dashed #d4930f' : '2px solid #3651d4';
    target.style.outlineOffset = '2px';
    const clear = () => { target.style.outline = prev.outline; target.style.outlineOffset = prev.offset; };
    setTimeout(() => {
      target.addEventListener('pointerdown', clear, { once: true });
      el.addEventListener('focus', clear, { once: true });
    }, 0);
  }

  // ---------- what's left for you ----------
  // Unanswered questions. When the form marks required fields, only those count.
  function needsYou(f) {
    if (!isEmpty(f)) return false;
    if (f.kind === 'checkbox') return f.required || self.JF_CONSENT.test(f.key); // optional ticks don't count
    return true;
  }

  function pagePos(f) {
    const r = highlightTarget(f.els[0]).getBoundingClientRect();
    return [r.top + scrollY, r.left + scrollX];
  }

  function leftFields() {
    const fields = collectFields();
    const marked = fields.some((f) => f.required);
    const empties = fields.filter(needsYou).filter((f) => !marked || f.required);
    empties.sort((a, b) => { const [ay, ax] = pagePos(a), [by, bx] = pagePos(b); return ay - by || ax - bx; });
    return { list: empties, onlyRequired: marked };
  }

  function leftInfo() {
    const { list, onlyRequired } = leftFields();
    return { left: list.length, onlyRequired };
  }

  // Scroll to the first question left, put the cursor in it, and ring it briefly.
  function jump() {
    const first = leftFields().list[0];
    if (!first) return false;
    const target = highlightTarget(first.els[0]);
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    const focusEl = first.els.find((e) => isVisible(e)) || first.els[0];
    try { focusEl.focus({ preventScroll: true }); } catch (e) { /* not focusable */ }
    const prev = { outline: target.style.outline, offset: target.style.outlineOffset };
    target.style.outline = '3px solid #1d2660';
    target.style.outlineOffset = '4px';
    setTimeout(() => { target.style.outline = prev.outline; target.style.outlineOffset = prev.offset; }, 2400);
    return true;
  }

  // ---------- toast ----------
  function toast(msg) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;';
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    // A small carbon-copy slip: the same offset impression as the Fill button.
    box.style.cssText = 'font:600 13px/1.45 ui-rounded,"SF Pro Rounded",system-ui,sans-serif;background:#1d2660;color:#fff;padding:11px 15px;border-radius:12px;box-shadow:4px 4px 0 #c3cdff;max-width:330px';
    box.textContent = msg + '.';
    root.appendChild(box);
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), 4000);
  }

  // ======================================================================
  // Answers from your resume: work history, education, skills
  // ======================================================================
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // What a field asks for, when it's part of a job or school entry.
  const ROLES = [
    ['jobTitle', /^(job |position |current job |current |most recent )?(title|job title|position|role|position title)$|^title of position$/],
    ['company', /^(current |most recent )?(company|employer|organization|organisation|company name|employer name|name of (company|employer))$/],
    ['jobLocation', /^(job |company |work |employer )?location$/],
    ['startMonth', /^(start|from)( date)? month$|^month (started|from)$/],
    ['startYear', /^(start|from)( date)? year$|^year (started|from)$/],
    ['endMonth', /^(end|to)( date)? month$|^month (ended|to)$/],
    ['endYear', /^(end|to)( date)? year$|^year (ended|to)$/],
    ['start', /^(from|start|start date|date started|from date|employment start date|dates from|date from)$/],
    ['end', /^(to|end|end date|date ended|to date|employment end date|dates to|date to|graduation date|end date or expected)$/],
    ['current', /currently work|current(ly)? (employed|position|role|job)|i currently|still work|present job|this is my current/],
    ['description', /^(role |job |position )?(description|responsibilities|duties|summary of (duties|responsibilities))$/],
    ['school', /^(school|university|college|institution|school name|university name|school or university|name of (school|institution))$/],
    ['degree', /^(degree|degree type|degree received|degree earned|degree obtained|diploma)$/],
    ['field', /^(field of study|major|discipline|area of study|concentration|course of study|program)$/],
    ['gpa', /^(gpa|grade point average|overall result gpa|cumulative gpa|overall gpa)$/],
    ['month', /^month$/],
    ['year', /^year$/],
  ];
  const ANCHORS = new Set(['jobTitle', 'company', 'school', 'degree']);
  const EXP_ONLY = new Set(['jobTitle', 'company', 'jobLocation', 'current', 'description']);
  const EDU_ONLY = new Set(['school', 'degree', 'field', 'gpa']);

  // "Month" / "Year" inputs sit under a "From" or "To" label (e.g. Workday).
  function dateSide(el) {
    let n = el;
    for (let i = 0; i < 5 && n; i++) {
      n = parentOf(n);
      if (!n || !n.getAttribute) break;
      const texts = [ariaText(n)];
      let sib = n.previousElementSibling;
      for (let k = 0; sib && k < 2; k++, sib = sib.previousElementSibling) texts.push(cleanText(sib));
      for (const t of texts) {
        if (/^(from|start)\b/i.test(t || '')) return 'start';
        if (/^(to|end)\b/i.test(t || '')) return 'end';
      }
    }
    return null;
  }

  function roleOf(f) {
    for (const [role, re] of ROLES) {
      if (!re.test(f.key)) continue;
      if (role === 'month' || role === 'year') {
        const side = dateSide(f.els[0]);
        return side ? side + (role === 'month' ? 'Month' : 'Year') : null;
      }
      return role;
    }
    return null;
  }

  // Group fields into job / school entries: from each anchor field (title,
  // company, school, degree) climb to the largest wrapper that still has
  // no repeated role. Wrappers that are mostly unrelated fields don't count.
  function findBlocks(fields) {
    const withRole = fields.map((f) => [f, roleOf(f)]).filter(([, r]) => r);
    const blocks = [];
    const claimed = new Set();
    for (const [f, r] of withRole) {
      if (!ANCHORS.has(r) || claimed.has(f)) continue;
      let node = f.els[0], best = null;
      for (let i = 0; i < 12; i++) {
        node = parentOf(node);
        if (!node || node === document.body || node === document.documentElement) break;
        const inside = withRole.filter(([g]) => containsDeep(node, g.els[0]));
        const roles = inside.map(([, x]) => x);
        if (new Set(roles).size !== roles.length) break; // reached a wrapper of several entries
        if (roles.some((x) => EXP_ONLY.has(x)) && roles.some((x) => EDU_ONLY.has(x))) break; // job + school mixed
        const total = fields.filter((g) => containsDeep(node, g.els[0])).length;
        if (inside.length >= 2 && inside.length / total >= 0.5) best = inside;
      }
      if (!best) continue;
      const roles = best.map(([, x]) => x);
      const type = roles.some((x) => EXP_ONLY.has(x)) ? 'exp' : roles.some((x) => EDU_ONLY.has(x)) ? 'edu' : null;
      if (!type) continue;
      best.forEach(([g]) => claimed.add(g));
      blocks.push({ type, fields: best });
    }
    const pos = (b) => b.fields[0][0].els[0];
    return blocks.sort((a, b) => (pos(a).compareDocumentPosition(pos(b)) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  }

  function findAddButton(type) {
    const SEC = type === 'exp' ? /work experience|employment|experience|work history|positions?\b/i : /education|school/i;
    for (const b of deepQueryAll(document, 'button, [role=button], a')) {
      if (!isVisible(b)) continue;
      const t = (cleanText(b) || b.getAttribute('aria-label') || '').replace(/^\+\s*/, '').trim();
      if (!/^add\b/i.test(t) || t.length > 40) continue;
      if (SEC.test(t) || SEC.test(b.getAttribute('aria-label') || '')) return b;
      let n = b;
      for (let i = 0; i < 5 && n; i++) {
        n = parentOf(n);
        const h = n && n.querySelector && n.querySelector('h1, h2, h3, h4, h5, legend, [role=heading]');
        if (h) { if (SEC.test(cleanText(h))) return b; break; }
      }
    }
    return null;
  }

  function parseMY(s) {
    const m = /^(?:(\d{1,2})\/)?(\d{4})$/.exec(String(s || '').trim());
    return m ? { m: m[1] ? +m[1] : null, y: m[2] } : null;
  }

  // Format a saved "MM/YYYY" date for whatever the field expects.
  function dateAnswer(f, s, part) {
    const d = parseMY(s);
    if (!d) return null;
    const mm = d.m ? String(d.m).padStart(2, '0') : '';
    const optionKind = ['select', 'combo', 'radio', 'buttons'].includes(f.kind);
    if (part === 'month') {
      if (!d.m) return null;
      return optionKind ? { value: MONTH_NAMES[d.m - 1], alts: [MONTH_NAMES[d.m - 1].slice(0, 3), mm, String(d.m)] } : { value: mm };
    }
    if (part === 'year') return { value: d.y };
    const el = f.els[0];
    if (el.type === 'month') return mm ? { value: `${d.y}-${mm}` } : null;
    if (el.type === 'date') return { value: `${d.y}-${mm || '01'}-01` };
    if (optionKind) return { value: d.m ? `${MONTH_NAMES[d.m - 1]} ${d.y}` : d.y, alts: [d.y] };
    const ph = (el.placeholder || el.getAttribute('aria-label') || '').toLowerCase();
    if (/mm\W*dd\W*yyyy/.test(ph)) return { value: `${mm || '01'}/01/${d.y}` };
    if (/^yyyy$/.test(ph.trim()) || !mm) return { value: d.y };
    return { value: `${mm}/${d.y}` };
  }

  const LONG_DEGREE = [[/^b\.?\s?s\.?(c\.?)?\b/i, 'Bachelor of Science'], [/^b\.?\s?a\.?\b/i, 'Bachelor of Arts'], [/^m\.?\s?s\.?(c\.?)?\b/i, 'Master of Science'],
    [/^m\.?\s?a\.?\b/i, 'Master of Arts'], [/^m\.?b\.?a\.?/i, 'Master of Business Administration'], [/^ph\.?\s?d/i, 'Doctor of Philosophy'], [/^b\.?\s?eng/i, 'Bachelor of Engineering']];
  function levelAlts(ed) {
    const lvl = ed.level || '';
    const base = lvl.replace(/'s$/, '');
    return [lvl, `${lvl} Degree`, `${base}s`, base, `${base}'s degree or equivalent`].filter(Boolean);
  }
  function degreeAlts(ed) {
    const d = ed.degree || '';
    const long = (LONG_DEGREE.find(([re]) => re.test(d)) || [])[1];
    return [long, d.replace(/\s+(in|of)\s+.*$/i, ''), ...levelAlts(ed)].filter(Boolean);
  }

  function blockAnswer(f, role, entry, type) {
    const datePart = (side) => (type === 'edu' && side === 'end' ? entry.end : entry[side]);
    switch (role) {
      case 'jobTitle': return entry.title ? { value: entry.title } : null;
      case 'company': return entry.company ? { value: entry.company } : null;
      case 'jobLocation': return entry.location ? { value: entry.location } : null;
      case 'description': return entry.description ? { value: entry.description } : null;
      case 'current': return entry.current ? { value: true } : null;
      case 'school': return entry.school ? { value: entry.school } : null;
      case 'degree': return entry.degree || entry.level ? { value: entry.degree || entry.level, alts: degreeAlts(entry) } : null;
      case 'field': return entry.field ? { value: entry.field } : null;
      case 'gpa': return entry.gpa ? { value: entry.gpa } : null;
      case 'start': return dateAnswer(f, datePart('start'), 'full');
      case 'startMonth': return dateAnswer(f, datePart('start'), 'month');
      case 'startYear': return dateAnswer(f, datePart('start'), 'year');
      case 'end': case 'endMonth': case 'endYear':
        if (entry.current) return null;
        return dateAnswer(f, datePart('end'), role === 'end' ? 'full' : role === 'endMonth' ? 'month' : 'year');
    }
    return null;
  }

  async function fillBlocks(rd, res, done) {
    const lists = { exp: rd.experience || [], edu: rd.education || [] };
    let blocks = findBlocks(collectFields());
    // Forms like Workday start with no entries and an "Add" button per section.
    for (const type of ['exp', 'edu']) {
      const want = Math.min(lists[type].length, 6);
      for (let tries = 0; tries < want; tries++) {
        const have = blocks.filter((b) => b.type === type).length;
        if (have >= want) break;
        const btn = findAddButton(type);
        if (!btn) break;
        clickLike(btn);
        await sleep(500);
        blocks = findBlocks(collectFields());
        if (blocks.filter((b) => b.type === type).length <= have) break;
      }
    }
    const index = { exp: 0, edu: 0 };
    for (const b of blocks) {
      const entry = lists[b.type][index[b.type]++];
      for (const [f] of b.fields) done.add(f.els[0]);
      if (!entry) continue;
      // "I currently work here" first: it often hides the end date.
      const ordered = b.fields.slice().sort((x, y) => (x[1] === 'current' ? -1 : y[1] === 'current' ? 1 : 0));
      for (const [f, role] of ordered) {
        if (f.blocked) continue;
        res.fields++;
        if (!isEmpty(f)) { res.alreadyAnswered++; continue; }
        const a = blockAnswer(f, role, entry, b.type);
        if (!a) continue;
        let out = null;
        try { out = await applyValue(f, a.value, a.alts); } catch (e) { out = null; }
        if (!out) continue;
        highlight(out.el, !!out.approx);
        res.filled++;
        res.fromResume++;
        if (out.approx) { res.review++; res.context++; } else res.direct++;
      }
    }
  }

  // Single questions answered from the resume (outside job/school entries).
  function resumeAnswer(f, rd) {
    const k = f.key.replace(/^(what is|what s|what was|please (select|indicate|enter|provide|list)|select|enter|indicate) (your )?/, '');
    const jobs = rd.experience || [];
    const job = jobs.find((j) => j.current) || jobs[0];
    const ed = (rd.education || [])[0];
    if (job && job.company && /^((current|most recent|present) )(company|employer|organization)( name)?$|^(company|employer)( name)?$/.test(k)) return { value: job.company };
    if (job && job.title && /^((current|most recent|present) )(job )?(title|position|role)$|^(job title|current title)$/.test(k)) return { value: job.title };
    if (ed) {
      if (ed.school && /^(school|university|college|institution)( name)?$|^(most recent |highest )?(school|university|college)( attended)?$|^name of (school|university|college|institution)$/.test(k)) return { value: ed.school };
      if (ed.level && /^(highest )?(level of education|education level|degree level)( completed| attained| achieved)?$|^highest (degree|education)( level)?( completed| attained| earned| obtained| received)?$/.test(k)) return { value: ed.level, alts: levelAlts(ed).slice(1) };
      if ((ed.degree || ed.level) && /^degree( type| received| earned| obtained)?$/.test(k)) return { value: ed.degree || ed.level, alts: degreeAlts(ed) };
      if (ed.field && /^(field of study|major|discipline|area of study|concentration|course of study)$/.test(k)) return { value: ed.field };
      if (ed.gpa && /^(cumulative |overall |undergraduate )?(gpa|grade point average)( out of 4 0)?$/.test(k)) return { value: ed.gpa };
      if (ed.end && /^(expected |anticipated )?(graduation|grad)( date| year)?$|^(year|date) of graduation$|^when did you( or will you)? graduate$/.test(k)) {
        return dateAnswer(f, ed.end, /year/.test(k) ? 'year' : 'full');
      }
    }
    if (jobs.length && /^(total |how many )?years of (professional |relevant |work |industry |related )?(work )?experience( do you have)?$|^years experience$/.test(k)) {
      return { value: String(self.JF_yearsOfExperience(jobs)), fuzzy: true };
    }
    if ((rd.skills || []).length && f.kind !== 'combo' && /^(skills|key skills|technical skills|top skills|relevant skills|list your skills)$/.test(k)) {
      return { value: rd.skills.join(', '), fuzzy: true };
    }
    return null;
  }

  // "8" → "5-10 years" / "8+" / "More than 5"
  function rangeOption(options, n) {
    if (!/^\d+$/.test(String(n))) return null;
    n = +n;
    const fits = (label) => {
      const l = label.toLowerCase();
      let m;
      if ((m = l.match(/(\d+)\s*(?:-|–|to)\s*(\d+)/))) return n >= +m[1] && n <= +m[2];
      if ((m = l.match(/(\d+)\s*\+|(\d+)\s*(?:years?\s*)?or more|more than\s*(\d+)|over\s*(\d+)/))) { const v = +(m[1] || m[2] || m[3] || m[4]); return /more than|over/.test(l) ? n > v : n >= v; }
      if ((m = l.match(/less than\s*(\d+)|under\s*(\d+)|fewer than\s*(\d+)|<\s*(\d+)/))) return n < +(m[1] || m[2] || m[3] || m[4]);
      if ((m = l.match(/^(\d+)\b/))) return n === +m[1];
      return false;
    };
    const c = options.filter((o) => fits(o.label));
    return c.length === 1 ? Object.assign({}, c[0], { approx: true }) : null;
  }

  // ---------- public actions ----------
  async function fill() {
    activate();
    if (running) return null;
    running = true;
    const res = { fields: 0, filled: 0, review: 0, alreadyAnswered: 0, resume: false, fromResume: 0, inferred: 0, direct: 0, context: 0, left: 0, onlyRequired: false };
    try {
      const data = await load();
      const rd = (await chrome.storage.local.get(DATA_KEY))[DATA_KEY] || null;
      // Contact details from the resume fill any profile gaps (your profile wins).
      if (rd && rd.contact) {
        const own = Object.fromEntries(Object.entries(data.profile).filter(([, v]) => v));
        data.profile = Object.assign({}, rd.contact, own);
      }
      if (self.JF_enrichProfile) data.profile = self.JF_enrichProfile(data.profile); // country/state from phone & location
      let company = null;
      try { company = self.JF_pageCompany ? self.JF_pageCompany() : null; } catch (e) { company = null; }
      const ctx = { company };
      const r = await attachResume();
      if (r) { res.resume = true; if (r.approx) res.review++; await sleep(300); }
      const done = new Set();
      if (rd) await fillBlocks(rd, res, done); // work experience & education entries
      // Two passes: answering one question can reveal follow-ups.
      for (let pass = 0; pass < 2; pass++) {
        const fields = collectFields();
        const dupes = duplicateKeys(fields);
        const quick = [], slow = [];
        for (const f of fields) {
          if (f.blocked || done.has(f.els[0])) continue;
          done.add(f.els[0]);
          res.fields++;
          if (!isEmpty(f)) { res.alreadyAnswered++; continue; } // never overwrite you
          if (!f.profileKey && dupes.has(f.key)) continue;
          const m = findAnswer(f, data, rd, ctx);
          if (m) (f.kind === 'combo' || f.kind === 'buttons' ? slow : quick).push([f, m]);
        }
        for (const [f, m] of [...quick, ...slow]) { // dropdowns one at a time, after plain fields
          let out = null;
          try { out = await applyValue(f, m.value, m.alts); } catch (e) { out = null; }
          if (!out) continue;
          const workedOut = m.fuzzy || !!out.approx || m.src === 'context' || m.src === 'intent';
          highlight(out.el, workedOut);
          res.filled++;
          if (m.src === 'resume') res.fromResume++;
          if (m.src === 'context' || m.src === 'intent') res.inferred++;
          if (workedOut) { res.review++; res.context++; } else res.direct++;
        }
        if (pass === 0) await sleep(400);
      }
      Object.assign(res, leftInfo());
      if (res.filled || res.resume) {
        toast(`ApplyOnce filled ${res.filled} field${res.filled === 1 ? '' : 's'}${res.resume ? ' and attached your resume' : ''}. ` +
          (res.left ? `${res.left} ${res.onlyRequired ? 'required ' : ''}left for you` : 'Nothing left to fill'));
      }
    } finally {
      running = false;
    }
    return res;
  }

  function snapshot() {
    const fields = collectFields();
    const dupes = duplicateKeys(fields);
    // Job / school entries belong to your resume details, not to learned answers.
    const inBlocks = new Set(findBlocks(fields).flatMap((b) => b.fields.map(([f]) => f)));
    const entries = [];
    for (const f of fields) {
      if (f.blocked || inBlocks.has(f) || (!f.profileKey && dupes.has(f.key))) continue;
      if (self.JF_CONSENT.test(f.key) || self.JF_EPHEMERAL.test(f.key)) continue;
      const v = readValue(f);
      if (v === '' || v == null) continue;
      if (f.kind === 'checkbox' && v === false) continue;
      if (typeof v === 'string') {
        if (v.length > MAX_LEARN_LEN || self.JF_ESSAY.test(f.key)) continue;
        if (self.JF_SENSITIVE.test(norm(v)) || /^\d{3}-?\d{2}-?\d{4}$/.test(v) || /^\d{13,19}$/.test(v.replace(/[\s-]/g, ''))) continue;
      }
      entries.push({ key: f.key, question: f.question, kind: f.kind, value: v, profileKey: f.profileKey });
    }
    return entries;
  }

  async function learn() {
    if (!alive()) { retire(); return { saved: 0, added: 0, resume: false }; }
    activate();
    const entries = snapshot();
    const resume = await saveResumeFromPage().catch(() => false);
    if (!entries.length) return { saved: 0, added: 0, resume };
    const r = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'applyonce:learn', entries }, (r) => {
          void (chrome.runtime && chrome.runtime.lastError);
          resolve(r || { saved: 0, added: 0 });
        });
      } catch (e) {
        retire(); // extension reloaded mid-save
        resolve({ saved: 0, added: 0 });
      }
    });
    return Object.assign(r, { resume });
  }

  function autoLearn() {
    if (!alive()) { retire(); return; }
    if (!settings.autoLearn || Date.now() - lastLearnAt < 1500) return;
    lastLearnAt = Date.now();
    learn().catch(() => ({ saved: 0 })).then((r) => {
      if (r.saved || r.resume) toast(`ApplyOnce remembered ${r.saved} answer${r.saved === 1 ? '' : 's'}${r.added ? ` (${r.added} new)` : ''}${r.resume ? ' and your resume' : ''}`);
    });
  }

  function onClick(e) {
    if (!alive()) { retire(); return; }
    const t0 = (e.composedPath && e.composedPath()[0]) || e.target;
    const b = t0 && t0.closest && t0.closest('button, input[type=submit], input[type=button], [role=button]');
    if (!b) return;
    const t = (b.innerText || b.value || b.getAttribute('aria-label') || '').trim();
    if (SUBMIT_RE.test(t)) autoLearn();
  }

  function activate() {
    if (active) return;
    active = true;
    document.addEventListener('submit', autoLearn, true);
    document.addEventListener('click', onClick, true);
    if (!alive()) return;
    chrome.storage.onChanged.addListener((changes) => {
      if (changes[KEY] && changes[KEY].newValue) settings = Object.assign({ autoLearn: true }, changes[KEY].newValue.settings);
    });
    load().catch(() => {});
  }

  function retire() {
    document.removeEventListener('submit', autoLearn, true);
    document.removeEventListener('click', onClick, true);
    active = false;
  }

  window.__jobFill = { fill, learn, leftInfo, jump, _collect: collectFields, _resumeInputs: resumeInputs };
})();
