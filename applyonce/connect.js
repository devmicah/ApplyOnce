// ApplyOnce connections: who to reach out to about the job you're looking at.
//
// On a LinkedIn job posting this adds a "Find connections" button under the
// Apply button. Anywhere else, the popup's people icon opens the same panel.
//
// It never searches LinkedIn by itself. It reads the posting you're looking at
// (company, title, and the "Meet the hiring team" people LinkedIn already shows)
// and builds LinkedIn's own people searches for you to open. Automated scraping
// breaks LinkedIn's terms and can get your account restricted; links don't.
//
//   window.__applyOnceConnect.open()   -> open the panel for this page
//   window.__applyOnceConnect.readJob() / .suggest(job, me) -> exposed for tests
(() => {
  if (window.__applyOnceConnect) return;

  const STORE_KEY = self.JF_STORE_KEY || 'applyonce';
  const RESUME_DATA_KEY = self.JF_RESUME_DATA_KEY || 'applyonce_resume_data';
  const alive = () => { try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };
  const TEST = () => window.__applyOnceTestLinkedIn === true; // test/linkedin.html only
  const isLinkedIn = () => /(^|\.)linkedin\.com$/.test(location.hostname) || TEST();
  const isLinkedInJob = () => isLinkedIn() && (/^\/jobs(\/|$)/.test(location.pathname) || TEST());
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => !!el && el.getClientRects().length > 0;

  // ======================================================================
  // Reading the job
  // ======================================================================
  const firstText = (sels, root = document) => {
    for (const s of sels) {
      for (const el of root.querySelectorAll(s)) { const t = clean(el.innerText || el.textContent); if (t && visible(el)) return t; }
    }
    return '';
  };

  // LinkedIn shows the job either on /jobs/view/<id> or as the right-hand pane
  // of a search (/jobs/search/?currentJobId=<id>). Class names change often,
  // so every lookup has a structural fallback.
  function detailsRoot() {
    return document.querySelector('.jobs-search__job-details, .jobs-details, .job-view-layout, .scaffold-layout__detail, main') || document.body;
  }

  function linkedInJob() {
    const root = detailsRoot();
    const title = firstText(['.job-details-jobs-unified-top-card__job-title', '.jobs-unified-top-card__job-title', '.top-card-layout__title', 'h1'], root);
    const coLink = [...root.querySelectorAll(
      '.job-details-jobs-unified-top-card__company-name a, .jobs-unified-top-card__company-name a, a.topcard__org-name-link, a[href*="/company/"]'
    )].find((a) => visible(a) && clean(a.innerText) && /\/company\/[^/?#]+/.test(a.getAttribute('href') || ''));
    const company = coLink ? clean(coLink.innerText) : firstText(['.job-details-jobs-unified-top-card__company-name', '.jobs-unified-top-card__company-name'], root);
    const companySlug = coLink ? decodeURIComponent((coLink.getAttribute('href').match(/\/company\/([^/?#]+)/) || [])[1] || '') : '';
    return { title, company, companySlug, people: hiringTeam(root), source: 'linkedin' };
  }

  // "Meet the hiring team" / "Job poster": people LinkedIn already shows on the posting.
  function hiringTeam(root) {
    const heads = [...root.querySelectorAll('h2, h3, h4, span, div')]
      .filter((el) => el.children.length <= 2 && /^(meet the hiring team|job poster|hiring team|people you can reach out to)$/i.test(clean(el.textContent)));
    const seen = new Set(), out = [];
    for (const h of heads) {
      let box = h.parentElement;
      for (let i = 0; i < 4 && box && !box.querySelector('a[href*="/in/"]'); i++) box = box.parentElement;
      if (!box) continue;
      for (const a of box.querySelectorAll('a[href*="/in/"]')) {
        const m = (a.getAttribute('href') || '').match(/\/in\/([^/?#]+)/);
        if (!m || seen.has(m[1])) continue;
        const card = a.closest('li, [class*="hirer-card"], [class*="hiring-team"]') || a.parentElement;
        const lines = String(card.innerText || "").split(/\s*\n\s*|\s{2,}/).map(clean).filter(Boolean);
        const name = (a.getAttribute('aria-label') || '').replace(/^view\s+|['’]s?\s+profile.*$|\s+profile$/gi, '').trim()
          || lines.find((l) => l.length > 1 && l.length < 60 && !/^(·|•)?\s*\d(st|nd|rd)\b|^message$|^connect$|^follow$|job poster|^view/i.test(l)) || '';
        if (!name) continue;
        const role = lines.find((l) => l !== name && !l.startsWith(name) && l.length > 3 && !/^(·|•)?\s*\d(st|nd|rd)\b|^message$|^connect$|^follow$|^job poster$|^view|mutual/i.test(l)) || '';
        seen.add(m[1]);
        out.push({ name: clean(name.split(/\s*[·•]\s*/)[0]), role: clean(role), url: `https://www.linkedin.com/in/${m[1]}/`, poster: /job poster/i.test(card.innerText) });
      }
    }
    return out.slice(0, 6);
  }

  function otherJob() {
    const og = (p) => (document.querySelector(`meta[property="og:${p}"]`) || {}).content || '';
    const company = (self.JF_pageCompany && self.JF_pageCompany()) || og('site_name');
    let title = firstText(['h1', '.posting-headline h2', '[data-automation-id="jobPostingHeader"]']) || og('title') || document.title;
    title = title.split(/\s+[-|–—]\s+|\s+at\s+/)[0];
    return { title: clean(title), company: clean(company), companySlug: '', people: [], source: 'page' };
  }

  function readJob() { return isLinkedIn() ? linkedInJob() : otherJob(); }

  // ======================================================================
  // Who to look for
  // ======================================================================
  const EARLY = /\b(new grad(uate)?|graduate|early[- ]career|entry[- ]level|university|campus|college|intern(ship)?|co[- ]?op|apprentice(ship)?|junior|associate|rotational|i)\b|\b20\d\d\b|\bjr\b/i;
  const TECH = /\b(engineer(ing)?|developer|software|swe|sde|data|devops|sre|machine learning|ml|security|platform|infrastructure|frontend|backend|full[- ]?stack|mobile|ios|android|qa)\b/i;

  // "Software Engineer II - Early Career (Redmond)" -> "Software Engineer"
  function roleCore(title) {
    let t = clean(title).split(/\s+[-|–—,:(]\s*|\s*\(|,/)[0];
    t = t.replace(/\b(senior|sr\.?|junior|jr\.?|lead|principal|staff|associate|entry[- ]level|new grad(uate)?|early[- ]career|intern(ship)?|i{1,3}|iv|[1-5])\b\.?/gi, ' ');
    return clean(t) || clean(title);
  }

  function search(job, keywords, network) {
    const kw = clean(keywords);
    if (job.companySlug && !network) {
      return `https://www.linkedin.com/company/${encodeURIComponent(job.companySlug)}/people/?keywords=${encodeURIComponent(kw)}`;
    }
    const q = new URLSearchParams({ keywords: clean(`${kw} ${job.company}`), origin: 'GLOBAL_SEARCH_HEADER' });
    if (network) q.set('network', JSON.stringify(network));
    return `https://www.linkedin.com/search/results/people/?${q}`;
  }

  // me: { profile, resume } from storage. Returns groups of suggestions.
  function suggest(job, me = {}) {
    const resume = me.resume || {}, title = job.title || '', role = roleCore(title);
    const groups = [];
    if (job.people && job.people.length) {
      groups.push({ name: 'On this posting', items: job.people.map((p) => ({ label: p.name, why: p.role || (p.poster ? 'Job poster' : 'Hiring team'), url: p.url, person: p })) });
    }
    if (!job.company) return groups;

    const close = [
      { label: 'Your connections there', why: `1st-degree connections at ${job.company}`, url: search(job, '', ['F']) },
      { label: 'Friends of friends', why: 'People a connection can introduce you to', url: search(job, '', ['S']) },
    ];
    const schools = [...new Set((resume.education || []).map((e) => clean(e.school)).filter(Boolean))].slice(0, 2);
    for (const s of schools) close.push({ label: `${s} alumni`, why: `People at ${job.company} who went to your school`, url: search(job, s) });
    const pastCos = [...new Set((resume.experience || []).map((e) => clean(e.company)).filter((c) => c && c.toLowerCase() !== job.company.toLowerCase()))].slice(0, 2);
    for (const c of pastCos) close.push({ label: `Also worked at ${c}`, why: 'Shared history makes an easy opener', url: search(job, c) });
    groups.push({ name: 'Warmest first', items: close });

    const hiring = [{ label: 'Recruiters', why: `Talent and recruiting at ${job.company}`, url: search(job, 'recruiter') }];
    if (EARLY.test(title)) hiring.unshift({ label: 'University recruiters', why: 'They hire for early-career roles', url: search(job, 'university recruiter') });
    if (TECH.test(title)) hiring.push({ label: 'Engineering managers', why: 'Often the hiring manager', url: search(job, 'engineering manager') });
    else if (role) {
      const boss = /\bmanager\b/i.test(role) ? role.replace(/\bmanager\b/i, 'director') : `${role} manager`;
      hiring.push({ label: 'Likely hiring managers', why: `Searches "${boss}"`, url: search(job, boss) });
    }
    if (role) hiring.push({ label: `${role}s`, why: 'People doing this job now; ask about the team', url: search(job, role) });
    groups.push({ name: 'People who hire for this', items: hiring });
    return groups;
  }

  // A short opener (under LinkedIn's 300-character connection-note limit).
  function message(job, me = {}, to = '') {
    const p = (me.profile || {}), resume = me.resume || {};
    const first = clean(p.preferredName || p.firstName || (p.fullName || '').split(' ')[0]);
    const greet = to ? `Hi ${clean(to).split(' ')[0]},` : 'Hi,';
    const role = job.title ? `the ${roleCore(job.title)} role` : 'an open role';
    const ed = (resume.education || [])[0], job0 = (resume.experience || [])[0];
    let about = '';
    if (job0 && job0.title && job0.company) about = ` I've been working as a ${clean(job0.title)} at ${clean(job0.company)}.`;
    else if (ed && ed.school) about = ` I'm ${ed.end && Number(String(ed.end).slice(-4)) < new Date().getFullYear() ? 'a graduate of' : 'studying at'} ${clean(ed.school)}.`;
    let text = `${greet} I'm applying for ${role} at ${job.company || 'your company'}.${about} Would you be open to a quick 10-minute chat about the team, or pointing me to the right person? Thank you!${first ? ` ${first}` : ''}`;
    if (text.length > 300) text = text.replace(about, '');
    return text;
  }

  async function me() {
    if (!alive()) return {};
    try {
      const a = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] || {};
      const r = (await chrome.storage.local.get(RESUME_DATA_KEY))[RESUME_DATA_KEY] || {};
      return { profile: a.profile || {}, settings: a.settings || {}, resume: r };
    } catch (e) { return {}; }
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall through */ }
    const t = Object.assign(document.createElement('textarea'), { value: text });
    t.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.append(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
    t.remove(); return ok;
  }

  // ======================================================================
  // UI (shadow DOM, so the page's styles can't touch it and ours don't leak)
  // ======================================================================
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap { --paper:#fbfbfd; --ink:#1d2660; --soft:#5b6390; --rule:#e1e4f0; --carbon:#3651d4; --on:#fff; --copy:#c3cdff; --wash:#eef1ff;
      font: 14px/1.45 ui-rounded, "SF Pro Rounded", "Nunito", system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); }
    @media (prefers-color-scheme: dark) { .wrap { --paper:#121630; --ink:#e8ebff; --soft:#9ea7d8; --rule:#2c3366; --carbon:#8fa3ff; --on:#10142e; --copy:#333f86; --wash:#1e2550; } }
    button { font: inherit; cursor: pointer; }
    .open { display:inline-flex; align-items:center; gap:8px; margin:12px 0 4px; padding:9px 16px; border:1.5px solid var(--carbon); border-radius:999px;
      background:var(--paper); color:var(--carbon); font-weight:700; box-shadow:3px 3px 0 var(--copy); }
    .open:hover { background:var(--wash); }
    .open.float { position:fixed; right:20px; bottom:20px; margin:0; z-index:2147483646; }
    .open svg, .panel svg { flex:none; }
    .panel { position:fixed; top:72px; right:20px; width:360px; max-width:calc(100vw - 32px); max-height:calc(100vh - 96px); overflow:auto;
      z-index:2147483647; background:var(--paper); border:1.5px solid var(--ink); border-radius:14px; box-shadow:6px 6px 0 var(--copy); padding:18px 18px 14px; }
    header { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; margin-bottom:12px; }
    h2 { margin:0; font-size:17px; line-height:1.25; }
    .x { border:0; background:none; color:var(--soft); font-size:22px; line-height:1; padding:0 2px; }
    .job { display:grid; gap:8px; margin-bottom:14px; }
    label { display:grid; gap:2px; font-size:11px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:var(--soft); }
    input { font:inherit; font-size:14px; color:var(--ink); background:transparent; border:0; border-bottom:1.5px solid var(--rule); padding:3px 0; outline:none; text-transform:none; letter-spacing:0; font-weight:500; }
    input:focus { border-bottom-color:var(--carbon); }
    h3 { margin:14px 0 6px; font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--soft); }
    ul { list-style:none; margin:0; padding:0; }
    li { display:flex; align-items:center; gap:8px; padding:8px 0; border-top:1px solid var(--rule); }
    li:first-child { border-top:0; }
    li a { flex:1; min-width:0; color:var(--ink); text-decoration:none; }
    li a b { display:block; font-weight:700; color:var(--carbon); }
    li a span { display:block; color:var(--soft); font-size:12.5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    li a:hover b { text-decoration:underline; }
    .mini { flex:none; border:1px solid var(--rule); background:var(--paper); color:var(--soft); border-radius:8px; padding:3px 8px; font-size:12px; }
    .mini:hover { color:var(--carbon); border-color:var(--carbon); }
    .msg { margin-top:14px; padding:12px; border-radius:10px; background:var(--wash); }
    .msg p { margin:0 0 8px; font-size:13px; white-space:pre-wrap; }
    .msg .stamp { border:0; border-radius:8px; padding:7px 12px; background:var(--carbon); color:var(--on); font-weight:700; box-shadow:2px 2px 0 var(--copy); }
    .note { margin:12px 0 0; font-size:12px; color:var(--soft); }
    .empty { color:var(--soft); font-size:13px; margin:0; }
  `;
  const PEOPLE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M17.5 14.6c2.2.4 3.6 2 4 4.4"/></svg>';

  const h = (tag, props = {}, kids = []) => {
    const n = Object.assign(document.createElement(tag), props);
    for (const k of [].concat(kids)) if (k != null) n.append(k);
    return n;
  };

  let panelHost = null;

  function closePanel() { if (panelHost) { panelHost.remove(); panelHost = null; } document.removeEventListener('keydown', onKey, true); }
  function onKey(e) { if (e.key === 'Escape') closePanel(); }

  async function openPanel() {
    closePanel();
    const job = readJob(), mine = await me();
    panelHost = h('div', { id: 'applyonce-connect-panel' });
    const root = panelHost.attachShadow({ mode: 'open' });
    root.append(h('style', { textContent: CSS }));
    const wrap = h('div', { className: 'wrap' });
    const panel = h('div', { className: 'panel', role: 'dialog' });
    panel.setAttribute('aria-label', 'Find connections');
    wrap.append(panel); root.append(wrap);

    const x = h('button', { className: 'x', textContent: '×', title: 'Close' });
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', closePanel);
    panel.append(h('header', {}, [h('h2', { textContent: 'Find connections' }), x]));

    const co = h('input', { value: job.company, placeholder: 'Company' });
    const ti = h('input', { value: job.title, placeholder: 'Role' });
    panel.append(h('div', { className: 'job' }, [h('label', {}, ['Company', co]), h('label', {}, ['Role', ti])]));
    const list = h('div');
    const msgBox = h('div', { className: 'msg' });
    panel.append(list, msgBox, h('p', { className: 'note', textContent: 'Links open LinkedIn\'s own search in a new tab. ApplyOnce doesn\'t search or collect profiles itself.' }));

    const render = () => {
      const cur = { ...job, company: clean(co.value), title: clean(ti.value) };
      // A company typed by hand may not match the LinkedIn page we read the slug from.
      if (cur.company.toLowerCase() !== clean(job.company).toLowerCase()) cur.companySlug = '';
      list.replaceChildren();
      const groups = suggest(cur, mine);
      if (!groups.length) list.append(h('p', { className: 'empty', textContent: 'Type the company name to see who to reach out to.' }));
      for (const g of groups) {
        const ul = h('ul');
        for (const it of g.items) {
          const a = h('a', { href: it.url, target: '_blank', rel: 'noopener noreferrer' }, [h('b', { textContent: it.label }), h('span', { textContent: it.why })]);
          const li = h('li', {}, [a]);
          if (it.person) {
            const c = h('button', { className: 'mini', textContent: 'Copy note' });
            c.addEventListener('click', async () => { c.textContent = (await copy(message(cur, mine, it.person.name))) ? 'Copied' : 'Copy failed'; setTimeout(() => { c.textContent = 'Copy note'; }, 1600); });
            li.append(c);
          }
          ul.append(li);
        }
        list.append(h('h3', { textContent: g.name }), ul);
      }
      const text = message(cur, mine);
      const btn = h('button', { className: 'stamp', textContent: 'Copy message' });
      btn.addEventListener('click', async () => { btn.textContent = (await copy(text)) ? 'Copied' : 'Copy failed'; setTimeout(() => { btn.textContent = 'Copy message'; }, 1600); });
      msgBox.replaceChildren(h('h3', { textContent: 'A short opener', style: 'margin-top:0' }), h('p', { textContent: text }), btn);
    };
    co.addEventListener('input', render);
    ti.addEventListener('input', render);
    render();
    document.documentElement.append(panelHost);
    document.addEventListener('keydown', onKey, true);
    if (!job.company) co.focus();
  }

  // ======================================================================
  // The button under a LinkedIn posting
  // ======================================================================
  let btnHost = null, lastJob = '', timer = 0;

  function makeButton(floating) {
    const host = h('div', { id: 'applyonce-connect-button' });
    host.style.cssText = floating ? '' : 'display:block';
    const root = host.attachShadow({ mode: 'open' });
    const b = h('button', { className: 'open' + (floating ? ' float' : ''), title: 'ApplyOnce: find people to reach out to about this role' });
    b.innerHTML = PEOPLE_ICON + '<span>Find connections</span>';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openPanel(); });
    root.append(h('style', { textContent: CSS }), h('div', { className: 'wrap' }, [b]));
    host.dataset.floating = floating ? '1' : '';
    return host;
  }

  // Under the row that holds Apply / Easy Apply / Save.
  function anchorRow() {
    const root = detailsRoot();
    const apply = [...root.querySelectorAll('button, a')].find((el) => visible(el) && /^(easy apply|apply|apply now)\b/i.test(clean(el.innerText)) && !el.closest('#applyonce-connect-button'));
    if (!apply) return null;
    let row = apply;
    for (let i = 0; i < 4 && row.parentElement; i++) {
      const p = row.parentElement;
      if (p === root || p.querySelector('h1')) break;
      row = p;
      if (getComputedStyle(p).display.includes('flex') && p.children.length > 1) break;
    }
    return row;
  }

  function jobId() {
    return new URLSearchParams(location.search).get('currentJobId') || (location.pathname.match(/\/jobs\/view\/(\d+)/) || [])[1] || location.pathname;
  }

  async function mount() {
    if (!alive()) { stop(); return; }
    if (!isLinkedInJob()) { if (btnHost) { btnHost.remove(); btnHost = null; } closePanel(); return; }
    const id = jobId();
    if (id !== lastJob) { lastJob = id; closePanel(); }
    const row = anchorRow();
    if (btnHost && btnHost.isConnected && (row ? btnHost.previousElementSibling === row : btnHost.dataset.floating)) return;
    const mine = await me();
    if ((mine.settings || {}).connectButton === false) { if (btnHost) btnHost.remove(); btnHost = null; return; }
    if (btnHost) btnHost.remove();
    btnHost = makeButton(!row);
    if (row) row.after(btnHost); else document.documentElement.append(btnHost);
  }

  let observer = null;
  function stop() { if (observer) observer.disconnect(); observer = null; if (btnHost) btnHost.remove(); closePanel(); }

  if (isLinkedIn()) {
    observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(mount, 400); });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    mount();
    if (alive()) {
      try {
        chrome.storage.onChanged.addListener((ch) => { if (ch[STORE_KEY]) { if (btnHost) btnHost.remove(); btnHost = null; mount(); } });
      } catch (e) { /* extension reloaded */ }
    }
  }

  window.__applyOnceConnect = { open: openPanel, close: closePanel, readJob, suggest, message, roleCore };
})();
