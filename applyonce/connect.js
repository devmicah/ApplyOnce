// ApplyOnce connections: people at the company you're applying to, starting
// with the ones you already know.
//
// On a LinkedIn job posting this adds a "Find connections" button under the
// Apply row. On other job sites, the popup's people icon opens a LinkedIn tab
// and the same panel there.
//
// When you click it, ApplyOnce runs a few LinkedIn people searches in hidden
// frames, as you, while you're signed in: your 1st-degree connections at the
// company, 2nd-degree people (with the mutual connection who can introduce
// you), recruiters, and alumni of your school. It reads the results LinkedIn
// renders, ranks them, and shows them. Nothing is stored or sent anywhere;
// results live in this tab's memory for 10 minutes.
//
//   window.__applyOnceConnect.open(job?) -> open the panel (job defaults to this page)
//   .readJob() / .parsePeople(doc) / .rank(people, job) -> exposed for tests
(() => {
  if (window.__applyOnceConnect || window.top !== window) return;

  const STORE_KEY = self.JF_STORE_KEY || 'applyonce';
  const RESUME_DATA_KEY = self.JF_RESUME_DATA_KEY || 'applyonce_resume_data';
  const HASH = '#applyonce-find=';
  const alive = () => { try { return !!(chrome && chrome.runtime && chrome.runtime.id); } catch (e) { return false; } };
  const TEST = () => window.__applyOnceTestLinkedIn === true; // test/linkedin.html only
  const isLinkedIn = () => /(^|\.)linkedin\.com$/.test(location.hostname) || TEST();
  const isLinkedInJob = () => isLinkedIn() && (/^\/jobs(\/|$)/.test(location.pathname) || TEST());
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => !!el && el.getClientRects().length > 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const profileSlug = (href) => { const m = String(href || '').match(/\/in\/([^/?#]+)/); return m ? decodeURIComponent(m[1]) : ''; };
  const goodImg = (img) => { const s = img && (img.currentSrc || img.getAttribute('src') || ''); return s && !/^data:image\/gif|ghost|spacer|blank/i.test(s) ? s : ''; };

  // ======================================================================
  // Reading the job
  // ======================================================================
  const firstText = (sels, root = document) => {
    for (const s of sels) {
      for (const el of root.querySelectorAll(s)) { const t = clean(el.innerText || el.textContent); if (t && visible(el)) return t; }
    }
    return '';
  };

  // LinkedIn shows the job on /jobs/view/<id> or as the right-hand pane of a
  // search. Class names change often, so every lookup has a structural fallback.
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
    // Some postings link the company by number (/company/1035/), which saves a lookup.
    const idLink = [...root.querySelectorAll('a[href*="/company/"]')].map((a) => (a.getAttribute('href').match(/\/company\/(\d+)/) || [])[1]).find(Boolean);
    return { title, company, companySlug, companyId: idLink || (/^\d+$/.test(companySlug) ? companySlug : ''), people: hiringTeam(root) };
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
        const slug = profileSlug(a.getAttribute('href'));
        if (!slug || seen.has(slug)) continue;
        const card = a.closest('li, [class*="hirer-card"], [class*="hiring-team"]') || a.parentElement;
        const lines = String(card.innerText || '').split(/\s*\n\s*|\s{2,}/).map(clean).filter(Boolean);
        const name = (a.getAttribute('aria-label') || '').replace(/^view\s+|['’]s?\s+profile.*$|\s+profile$/gi, '').trim()
          || lines.find((l) => l.length > 1 && l.length < 60 && !/^(·|•)?\s*\d(st|nd|rd)\b|^message$|^connect$|^follow$|job poster|^view/i.test(l)) || '';
        if (!name) continue;
        const headline = lines.find((l) => l !== name && !l.startsWith(name) && l.length > 3 && !/^(·|•)?\s*\d(st|nd|rd)\b|^message$|^connect$|^follow$|^job poster$|^view|mutual/i.test(l)) || '';
        seen.add(slug);
        out.push({
          slug, name: clean(name.split(/\s*[·•]\s*/)[0]), headline: clean(headline),
          degree: (card.innerText.match(/\b(1st|2nd|3rd\+?)\b/) || [])[1] || '',
          photo: goodImg(card.querySelector('img')), url: `https://www.linkedin.com/in/${slug}/`,
          tags: [/job poster/i.test(card.innerText) ? 'poster' : 'hiring'],
        });
      }
    }
    return out.slice(0, 6);
  }

  function otherJob() {
    const og = (p) => (document.querySelector(`meta[property="og:${p}"]`) || {}).content || '';
    const company = (self.JF_pageCompany && self.JF_pageCompany()) || og('site_name');
    let title = firstText(['h1', '.posting-headline h2', '[data-automation-id="jobPostingHeader"]']) || og('title') || document.title;
    title = title.split(/\s+[-|–—]\s+|\s+at\s+/)[0];
    return { title: clean(title), company: clean(company), companySlug: '', companyId: '', people: [] };
  }

  function readJob() { return isLinkedIn() ? linkedInJob() : otherJob(); }

  // ======================================================================
  // Loading LinkedIn pages in the background
  // ======================================================================
  const li = (path) => (TEST() ? `/test/li-mock.html?p=${encodeURIComponent(path)}` : path);
  const peoplePath = (params) => '/search/results/people/?' + new URLSearchParams({ ...params, origin: 'FACETED_SEARCH' });

  // Two pages at a time, so a click never opens a burst of LinkedIn loads.
  const limit = (() => {
    let active = 0; const q = [];
    const next = () => {
      if (active >= 2 || !q.length) return;
      active++;
      const [fn, res] = q.shift();
      fn().then(res, () => res({ error: 'failed' })).finally(() => { active--; next(); });
    };
    return (fn) => new Promise((res) => { q.push([fn, res]); next(); });
  })();

  // Load a LinkedIn page in a hidden, sandboxed frame and read it once its
  // results stop changing. The sandbox keeps the page from navigating this tab.
  function loadFrame(path, parse, timeout = 20000) {
    return new Promise((resolve) => {
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts allow-same-origin');
      f.setAttribute('aria-hidden', 'true');
      f.tabIndex = -1;
      // In the viewport but invisible: Chrome throttles off-screen frames and their lazy images.
      f.style.cssText = 'position:fixed;left:0;top:0;width:1200px;height:1400px;opacity:0;pointer-events:none;z-index:-2147483647;border:0';
      const started = Date.now();
      let done = false, last = -1, stable = 0;
      const finish = (r) => { if (done) return; done = true; clearInterval(iv); f.remove(); resolve(r); };
      const check = (final) => {
        let d, href;
        try { d = f.contentDocument; href = f.contentWindow.location.href; } catch (e) { return { error: 'blocked' }; }
        if (/\/(login|authwall|checkpoint|uas\/login|signup)\b/.test(href || '')) return { error: 'signin' };
        if (!d || !d.body || href === 'about:blank') return final ? { error: 'timeout' } : null;
        const items = parse(d);
        if (items.length) {
          stable = items.length === last ? stable + 1 : 0;
          last = items.length;
          if (stable >= 2 || final) return { items };
        } else if (Date.now() - started > 5000 && d.readyState === 'complete' && /no results found|no results|try removing filters|didn.t find/i.test(d.body.innerText || '')) {
          return { items: [] };
        }
        return final ? { items, error: items.length ? undefined : 'timeout' } : null;
      };
      const iv = setInterval(() => { const r = check(Date.now() - started > timeout); if (r) finish(r); }, 500);
      f.src = li(path);
      document.documentElement.append(f);
    });
  }

  // One person per result card, from whatever markup LinkedIn renders: the
  // card's first profile link is the person (later ones are mutual connections),
  // and the rest is read from its lines of text.
  const NOISE = /^(view\b.*profile|[•·]?\s*(1st|2nd|3rd\+?)( degree connection)?|.*degree connection|message|connect|follow|following|pending|send inmail|save|more|premium|verified|open to work|hiring|status is .*|[•·])$/i;
  function parsePeople(doc) {
    const root = doc.querySelector('main') || doc.body;
    if (!root) return [];
    const out = [], seen = new Set();
    for (const a of root.querySelectorAll('a[href*="/in/"]')) {
      const slug = profileSlug(a.getAttribute('href'));
      if (!slug || seen.has(slug)) continue;
      const card = a.closest('li');
      if (!card || profileSlug(card.querySelector('a[href*="/in/"]').getAttribute('href')) !== slug) continue;
      const p = parseCard(card, slug);
      if (p) { seen.add(slug); out.push(p); }
    }
    return out;
  }

  function parseCard(card, slug) {
    let name = '';
    for (const a of card.querySelectorAll('a[href*="/in/"]')) {
      if (profileSlug(a.getAttribute('href')) !== slug) continue;
      const s = a.querySelector('span[aria-hidden="true"]');
      const t = clean(s ? s.textContent : String(a.innerText || '').split('\n')[0]);
      if (t && !/^view\b/i.test(t)) { name = t; break; }
    }
    if (!name) { const img = card.querySelector('img[alt]'); name = clean(img && img.alt); }
    name = clean(name.replace(/^view\s+|['’]s?\s+profile.*$/gi, '').split(/\s*[•·]\s*/)[0]);
    if (!name || /^linkedin member$/i.test(name)) return null;
    const lines = String(card.innerText || '').split('\n').map(clean).filter(Boolean);
    const text = lines.join('\n');
    const rest = lines.filter((l) => l !== name && !l.startsWith(name + ' ') && !NOISE.test(l) && !/mutual connection|followers?$|^(current|past|summary|skills):/i.test(l));
    const current = (lines.find((l) => /^current:/i.test(l)) || '').replace(/^current:\s*/i, '');
    return {
      slug, name,
      headline: rest[0] || current,
      degree: (text.match(/\b(1st|2nd|3rd\+?)\b/) || [])[1] || '',
      mutual: lines.find((l) => /mutual connection/i.test(l)) || '',
      photo: goodImg(card.querySelector('img')),
      url: `https://www.linkedin.com/in/${encodeURIComponent(slug)}/`,
    };
  }

  // LinkedIn filters people by company number, not name. Read it from the company page.
  const idCache = new Map();
  async function companyId(slug) {
    if (!slug) return '';
    if (idCache.has(slug)) return idCache.get(slug);
    let id = '';
    try {
      const html = await (await fetch(li(`/company/${encodeURIComponent(slug)}/`), { credentials: 'include' })).text();
      const counts = {};
      for (const re of [/urn:li:fsd_company:(\d+)/g, /urn:li:company:(\d+)/g, /"companyId":(\d+)/g, /normalized_company:(\d+)/g]) {
        for (const m of html.matchAll(re)) counts[m[1]] = (counts[m[1]] || 0) + 1;
      }
      id = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || '';
    } catch (e) { /* fall back to the company's People tab */ }
    idCache.set(slug, id);
    return id;
  }

  // Off LinkedIn we only know the company's name: take the top company result.
  async function companySlug(name) {
    const r = await limit(() => loadFrame(`/search/results/companies/?${new URLSearchParams({ keywords: name })}`, (d) => {
      const root = d.querySelector('main') || d.body;
      return root ? [...root.querySelectorAll('a[href*="/company/"]')].map((a) => (a.getAttribute('href').match(/\/company\/([^/?#]+)/) || [])[1]).filter(Boolean) : [];
    }, 15000));
    return { slug: (r.items || [])[0] || '', error: r.error };
  }

  // ======================================================================
  // Finding and ranking people
  // ======================================================================
  const EARLY = /\b(new grad(uate)?|graduate|early[- ]career|entry[- ]level|university|campus|college|intern(ship)?|co[- ]?op|apprentice(ship)?|junior|rotational)\b|\b20\d\d\b/i;
  const RECRUITER = /recruit|talent|sourc(er|ing)|people partner|hiring/i;

  function merge(map, p, tags = []) {
    const k = p.name.toLowerCase();
    const cur = map.get(k) || { ...p, tags: [] };
    for (const f of ['photo', 'headline', 'degree', 'mutual', 'url']) if (!cur[f] && p[f]) cur[f] = p[f];
    if (p.degree && /1st/.test(p.degree)) cur.degree = p.degree;
    cur.tags = [...new Set([...cur.tags, ...(p.tags || []), ...tags])];
    if (RECRUITER.test(cur.headline || '') && !cur.tags.includes('recruiter')) cur.tags.push('recruiter');
    map.set(k, cur);
  }

  // "Sam Lee is a mutual connection" -> "Sam Lee can introduce you"
  function intro(t) {
    let m;
    if ((m = t.match(/^(.+?) is a mutual connection/i))) return `${m[1]} can introduce you`;
    if ((m = t.match(/^(.+?),? and (\d+) other mutual connections?/i))) return `${m[1]} and ${m[2]} other${m[2] === '1' ? '' : 's'} you know can introduce you`;
    if ((m = t.match(/^(.+?) and (.+?) are mutual connections/i))) return `${m[1]} or ${m[2]} can introduce you`;
    if ((m = t.match(/(\d+) mutual connections?/i))) return `${m[1]} of your connections know them`;
    return t;
  }

  function points(p, job, school) {
    const out = [];
    const t = p.tags;
    if (t.includes('poster')) out.push({ warm: true, text: 'Posted this job. Message them directly.' });
    else if (t.includes('hiring')) out.push({ warm: true, text: 'On the hiring team for this role.' });
    if (/1st/.test(p.degree)) out.push({ warm: true, text: "You're connected. Ask them for a referral." });
    else if (p.mutual) out.push({ warm: true, label: 'Warm intro', text: intro(p.mutual) });
    if (t.includes('alumni') && school) out.push({ text: `Also went to ${school}.` });
    if (t.includes('recruiter') && !t.includes('poster') && !t.includes('hiring')) out.push({ text: `Recruits for ${job.company || 'the company'}. Can get your resume seen.` });
    return out.slice(0, 2);
  }

  function score(p) {
    const t = p.tags;
    // People you already know first, then the hiring team, then warm intros.
    let s = 0;
    if (t.includes('poster')) s += 100; else if (t.includes('hiring')) s += 90;
    if (/1st/.test(p.degree)) s += 200;
    else if (p.mutual) s += 60 + Math.min(10, Number((p.mutual.match(/(\d+)/) || [])[1] || 1));
    else if (/2nd/.test(p.degree)) s += 30;
    else if (/3rd/.test(p.degree)) s += 5;
    if (t.includes('recruiter')) s += 20;
    if (t.includes('alumni')) s += 15;
    if (p.photo) s += 1;
    return s;
  }

  function rank(people, job, school) {
    return people.map((p) => ({ ...p, points: points(p, job, school), score: score(p) })).sort((a, b) => b.score - a.score);
  }

  const resultCache = new Map(); // `${company}|${school}` -> { at, people }

  // Calls onUpdate(people) as each search comes back. Resolves with a summary.
  async function find(job, mine, onUpdate) {
    const school = clean(((mine.resume || {}).education || []).map((e) => e.school).find(Boolean));
    const key = `${(job.companySlug || job.company).toLowerCase()}|${school}`;
    const hit = resultCache.get(key);
    const map = new Map();
    const push = () => onUpdate(rank([...map.values()], job, school));
    for (const p of job.people || []) merge(map, p);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) { for (const p of hit.people) merge(map, p); push(); return { done: true }; }
    push();

    let slug = job.companySlug;
    if (!slug && !job.companyId) {
      if (!job.company) return { error: 'company' };
      const r = await companySlug(job.company);
      if (r.error === 'signin') return { error: 'signin' };
      slug = r.slug;
      if (!slug) return { error: 'company' };
      job.companySlug = slug;
    }
    const id = job.companyId || await companyId(slug);
    const searches = [];
    const recruiterWords = EARLY.test(job.title || '') ? 'university recruiter' : 'recruiter';
    if (id) {
      const co = { currentCompany: JSON.stringify([String(id)]) };
      searches.push([peoplePath({ ...co, network: '["F"]' }), []]);
      searches.push([peoplePath({ ...co, network: '["S"]' }), []]);
      searches.push([peoplePath({ ...co, keywords: recruiterWords }), []]);
      if (school) searches.push([peoplePath({ ...co, keywords: school }), ['alumni']]);
    } else {
      // No company number: the company's People tab lists employees with your degree of connection.
      const base = `/company/${encodeURIComponent(slug)}/people/`;
      searches.push([base, []]);
      searches.push([`${base}?${new URLSearchParams({ keywords: recruiterWords })}`, []]);
      if (school) searches.push([`${base}?${new URLSearchParams({ keywords: school })}`, ['alumni']]);
    }
    let signin = false, failed = 0;
    await Promise.all(searches.map(([path, tags]) => limit(async () => {
      const r = await loadFrame(path, parsePeople);
      if (r.error === 'signin') signin = true;
      else if (r.error && !(r.items || []).length) failed++;
      for (const p of r.items || []) merge(map, p, tags);
      push();
    })));
    if (signin) return { error: 'signin' };
    if (failed === searches.length) return { error: 'blocked' };
    resultCache.set(key, { at: Date.now(), people: [...map.values()] });
    return { done: true };
  }

  async function me() {
    if (!alive()) return {};
    try {
      const a = (await chrome.storage.local.get(STORE_KEY))[STORE_KEY] || {};
      const r = (await chrome.storage.local.get(RESUME_DATA_KEY))[RESUME_DATA_KEY] || {};
      return { profile: a.profile || {}, settings: a.settings || {}, resume: r };
    } catch (e) { return {}; }
  }

  // ======================================================================
  // UI (shadow DOM, so the page's styles can't touch it and ours don't leak)
  // ======================================================================
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap { --paper:#fbfbfd; --ink:#1d2660; --soft:#5b6390; --rule:#e1e4f0; --carbon:#3651d4; --on:#fff; --copy:#c3cdff; --wash:#eef1ff; --skel:#e9ebf5;
      font: 14px/1.4 ui-rounded, "SF Pro Rounded", "Nunito", system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); }
    @media (prefers-color-scheme: dark) { .wrap { --paper:#121630; --ink:#e8ebff; --soft:#9ea7d8; --rule:#2c3366; --carbon:#8fa3ff; --on:#10142e; --copy:#333f86; --wash:#1e2550; --skel:#242b55; } }
    button { font: inherit; cursor: pointer; }
    .open { display:inline-flex; align-items:center; gap:8px; padding:8px 16px; border:1.5px solid var(--carbon); border-radius:999px;
      background:var(--paper); color:var(--carbon); font-weight:700; box-shadow:3px 3px 0 var(--copy); }
    .open:hover { background:var(--wash); }
    .open.float { position:fixed; right:20px; bottom:20px; z-index:2147483646; }
    .panel { position:fixed; top:72px; right:20px; width:380px; max-width:calc(100vw - 32px); max-height:calc(100vh - 96px); overflow:auto;
      z-index:2147483647; background:var(--paper); border:1.5px solid var(--ink); border-radius:14px; box-shadow:6px 6px 0 var(--copy); padding:16px 16px 12px; }
    header { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; margin-bottom:6px; }
    h2 { margin:0; font-size:17px; line-height:1.25; }
    .sub { margin:2px 0 0; color:var(--soft); font-size:12.5px; }
    .x { border:0; background:none; color:var(--soft); font-size:22px; line-height:1; padding:0 2px; }
    ul { list-style:none; margin:8px 0 0; padding:0; }
    li { display:flex; gap:12px; padding:12px 0; border-top:1px solid var(--rule); }
    li:first-child { border-top:0; }
    .pic { flex:none; width:44px; height:44px; border-radius:50%; object-fit:cover; background:var(--wash); color:var(--carbon);
      display:flex; align-items:center; justify-content:center; font-weight:700; font-size:15px; }
    .who { min-width:0; flex:1; }
    .name { display:flex; align-items:baseline; gap:6px; }
    .name a { color:var(--ink); font-weight:700; text-decoration:none; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .name a:hover { color:var(--carbon); text-decoration:underline; }
    .deg { flex:none; font-size:11.5px; color:var(--soft); }
    .title { color:var(--ink); font-size:13px; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
    .rel { color:var(--soft); font-size:12px; margin-top:1px; }
    .pt { margin-top:6px; font-size:12.5px; padding:5px 8px; border-radius:8px; background:var(--wash); }
    .pt.warm { background:var(--carbon); color:var(--on); }
    .pt b { font-weight:700; }
    .skel .pic, .skel .bar { background:var(--skel); animation:pulse 1.2s ease-in-out infinite; }
    .skel .bar { height:10px; border-radius:5px; margin:6px 0; }
    @keyframes pulse { 50% { opacity:.45; } }
    .more { margin-top:8px; width:100%; padding:8px; border:1px solid var(--rule); border-radius:10px; background:none; color:var(--carbon); font-weight:700; }
    .state { margin:10px 0 0; color:var(--soft); font-size:13px; }
    .foot { margin-top:12px; padding-top:10px; border-top:1px solid var(--rule); display:flex; justify-content:space-between; gap:10px; font-size:12px; color:var(--soft); }
    .foot a { color:var(--carbon); font-weight:700; text-decoration:none; white-space:nowrap; }
  `;
  const PEOPLE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><circle cx="17" cy="9" r="2.5"/><path d="M17.5 14.6c2.2.4 3.6 2 4 4.4"/></svg>';

  const h = (tag, props = {}, kids = []) => {
    const n = Object.assign(document.createElement(tag), props);
    for (const k of [].concat(kids)) if (k != null && k !== '') n.append(k);
    return n;
  };
  const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

  function personRow(p, job) {
    const pic = p.photo ? h('img', { className: 'pic', src: p.photo, alt: '', referrerPolicy: 'no-referrer' }) : h('div', { className: 'pic', textContent: initials(p.name) });
    if (p.photo) pic.addEventListener('error', () => pic.replaceWith(h('div', { className: 'pic', textContent: initials(p.name) })), { once: true });
    const rel = p.tags.includes('poster') ? 'Job poster' : p.tags.includes('hiring') ? 'Hiring team' : `Works at ${job.company}`;
    return h('li', {}, [
      pic,
      h('div', { className: 'who' }, [
        h('div', { className: 'name' }, [h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', textContent: p.name }), p.degree ? h('span', { className: 'deg', textContent: `· ${p.degree}` }) : null]),
        p.headline ? h('div', { className: 'title', textContent: p.headline }) : null,
        h('div', { className: 'rel', textContent: rel }),
        ...p.points.map((pt) => h('div', { className: 'pt' + (pt.warm ? ' warm' : '') }, pt.label ? [h('b', { textContent: pt.label + ': ' }), pt.text] : [pt.text])),
      ]),
    ]);
  }

  function skeleton(n) {
    return h('ul', { className: 'skel' }, Array.from({ length: n }, () => h('li', {}, [h('div', { className: 'pic' }), h('div', { className: 'who' }, [h('div', { className: 'bar', style: 'width:45%' }), h('div', { className: 'bar', style: 'width:80%' }), h('div', { className: 'bar', style: 'width:60%' })])])));
  }

  let panelHost = null, runId = 0;

  function closePanel() { runId++; if (panelHost) { panelHost.remove(); panelHost = null; } document.removeEventListener('keydown', onKey, true); }
  function onKey(e) { if (e.key === 'Escape') closePanel(); }

  async function openPanel(given) {
    closePanel();
    const run = ++runId;
    const job = given && given.company ? { people: [], companySlug: '', companyId: '', title: '', ...given } : readJob();
    const mine = await me();
    panelHost = h('div', { id: 'applyonce-connect-panel' });
    const root = panelHost.attachShadow({ mode: 'open' });
    root.append(h('style', { textContent: CSS }));
    const panel = h('div', { className: 'panel', role: 'dialog' });
    panel.setAttribute('aria-label', 'Find connections');
    root.append(h('div', { className: 'wrap' }, [panel]));

    const x = h('button', { className: 'x', textContent: '×', title: 'Close' });
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', closePanel);
    const sub = h('p', { className: 'sub', textContent: 'Looking through your network…' });
    panel.append(h('header', {}, [h('div', {}, [h('h2', { textContent: job.company ? `People at ${job.company}` : 'Find connections' }), sub]), x]));
    const list = h('div'), state = h('p', { className: 'state' });
    const seeAll = h('a', { target: '_blank', rel: 'noopener noreferrer', textContent: 'See all on LinkedIn' });
    seeAll.href = 'https://www.linkedin.com' + peoplePath({ keywords: job.company || '' });
    panel.append(list, state, h('div', { className: 'foot' }, [h('span', { textContent: 'Found with LinkedIn searches as you. Nothing is saved.' }), seeAll]));
    document.documentElement.append(panelHost);
    document.addEventListener('keydown', onKey, true);

    let shown = 8, people = [], loading = true;
    const render = () => {
      if (run !== runId) return;
      const known = people.filter((p) => /1st/.test(p.degree)).length;
      const warm = people.filter((p) => !/1st/.test(p.degree) && p.mutual).length;
      sub.textContent = (loading ? 'Looking through your network… ' : '') + (people.length ? `${people.length} found · ${known} you know · ${warm} warm intro${warm === 1 ? '' : 's'}` : '');
      const ul = h('ul', {}, people.slice(0, shown).map((p) => personRow(p, job)));
      const kids = [ul];
      if (loading) kids.push(skeleton(people.length ? 1 : 3));
      if (people.length > shown) {
        const more = h('button', { className: 'more', textContent: `Show ${Math.min(8, people.length - shown)} more` });
        more.addEventListener('click', () => { shown += 8; render(); });
        kids.push(more);
      }
      list.replaceChildren(...kids);
    };
    render();

    const res = await find(job, mine, (p) => { people = p; render(); }).catch(() => ({ error: 'blocked' }));
    if (run !== runId) return;
    if (job.companySlug && !/\/company\//.test(seeAll.href)) seeAll.href = `https://www.linkedin.com/company/${encodeURIComponent(job.companySlug)}/people/`;
    loading = false;
    render();
    const msg = {
      signin: 'Sign in to LinkedIn in this browser, then try again.',
      company: job.company ? `Couldn't find ${job.company} on LinkedIn.` : "Couldn't tell which company this job is at.",
      blocked: "LinkedIn didn't load in the background. Use See all on LinkedIn instead.",
    }[res.error];
    state.textContent = msg || (people.length ? '' : 'No one found here yet. Try See all on LinkedIn.');
  }

  // ======================================================================
  // The button under a LinkedIn posting
  // ======================================================================
  let btnHost = null, lastJob = '', timer = 0;

  function makeButton(floating) {
    const host = h('div', { id: 'applyonce-connect-button' });
    host.style.cssText = floating ? '' : 'display:block;clear:both;position:relative;margin:12px 0 4px';
    const root = host.attachShadow({ mode: 'open' });
    const b = h('button', { className: 'open' + (floating ? ' float' : ''), title: 'ApplyOnce: find people you know at this company' });
    b.innerHTML = PEOPLE_ICON + '<span>Find connections</span>';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openPanel(); });
    root.append(h('style', { textContent: CSS }), h('div', { className: 'wrap' }, [b]));
    host.dataset.floating = floating ? '1' : '';
    return host;
  }

  function applyButton() {
    return [...detailsRoot().querySelectorAll('button, a')].find((el) => visible(el) && /^(easy apply|apply|apply now)\b/i.test(clean(el.innerText)) && !el.closest('#applyonce-connect-button'));
  }

  // The row that holds Apply / Easy Apply / Save.
  function anchorRow(apply) {
    const root = detailsRoot();
    let row = apply;
    for (let i = 0; i < 4 && row.parentElement; i++) {
      const p = row.parentElement;
      if (p === root || p.querySelector('h1')) break;
      row = p;
      if (getComputedStyle(p).display.includes('flex') && p.children.length > 1) break;
    }
    return row;
  }

  // LinkedIn's action rows can be shorter than their buttons, so "after the
  // row" can still sit under Apply. Measure, and push the button clear of it.
  function clearOf(apply) {
    if (!btnHost || btnHost.dataset.floating) return;
    const inner = btnHost.shadowRoot.querySelector('.open');
    btnHost.style.marginTop = '12px';
    const a = apply.getBoundingClientRect(), b = inner.getBoundingClientRect();
    let bottom = a.bottom;
    for (const el of anchorRow(apply).querySelectorAll('button, a')) {
      const r = el.getBoundingClientRect();
      if (r.height && r.bottom > bottom && r.top < a.bottom) bottom = r.bottom;
    }
    if (b.top < bottom + 8) btnHost.style.marginTop = `${12 + Math.ceil(bottom + 8 - b.top)}px`;
  }

  function jobId() {
    return new URLSearchParams(location.search).get('currentJobId') || (location.pathname.match(/\/jobs\/view\/(\d+)/) || [])[1] || location.pathname;
  }

  async function mount() {
    if (!alive() && !TEST()) { stop(); return; }
    if (!isLinkedInJob()) { if (btnHost) { btnHost.remove(); btnHost = null; } return; }
    const id = jobId();
    if (id !== lastJob) { if (lastJob && panelHost) closePanel(); lastJob = id; }
    const apply = applyButton();
    const row = apply && anchorRow(apply);
    const placed = btnHost && btnHost.isConnected && (row ? btnHost.previousElementSibling === row : btnHost.dataset.floating);
    if (!placed) {
      const mine = await me();
      if ((mine.settings || {}).connectButton === false) { if (btnHost) btnHost.remove(); btnHost = null; return; }
      if (btnHost) btnHost.remove();
      btnHost = makeButton(!row);
      if (row) row.after(btnHost); else document.documentElement.append(btnHost);
    }
    if (apply) clearOf(apply);
  }

  let observer = null;
  function stop() { if (observer) observer.disconnect(); observer = null; if (btnHost) btnHost.remove(); closePanel(); }

  if (isLinkedIn()) {
    observer = new MutationObserver((muts) => {
      if (muts.every((m) => btnHost && (m.target === btnHost || btnHost.contains(m.target)))) return;
      clearTimeout(timer); timer = setTimeout(mount, 400);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    mount();
    if (alive()) {
      try { chrome.storage.onChanged.addListener((ch) => { if (ch[STORE_KEY]) { if (btnHost) btnHost.remove(); btnHost = null; mount(); } }); } catch (e) { /* extension reloaded */ }
    }
    // Sent here from another job site by the popup: open the panel for that company.
    const fromHash = () => {
      if (!location.hash.startsWith(HASH)) return;
      let job = null;
      try { job = JSON.parse(decodeURIComponent(location.hash.slice(HASH.length))); } catch (e) { /* ignore */ }
      history.replaceState(null, '', location.pathname + location.search);
      if (job && job.company) setTimeout(() => openPanel({ company: clean(job.company).slice(0, 100), title: clean(job.title).slice(0, 200) }), 800);
    };
    window.addEventListener('hashchange', fromHash);
    fromHash();
  }

  window.__applyOnceConnect = { open: openPanel, close: closePanel, readJob, parsePeople, rank, intro };
})();
