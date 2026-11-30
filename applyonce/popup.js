const $ = (id) => document.getElementById(id);
const KEY = self.JF_STORE_KEY;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

async function getData() {
  const stored = (await chrome.storage.local.get(KEY))[KEY] || {};
  const d = self.JF_emptyData();
  Object.assign(d.settings, stored.settings);
  Object.assign(d.profile, stored.profile);
  Object.assign(d.answers, stored.answers);
  return d;
}

function show(msg, kind = '') {
  const s = $('status');
  s.hidden = !msg;
  s.className = 'status ' + kind;
  s.textContent = msg || '';
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^(https?|file):/.test(tab.url || '')) throw new Error("ApplyOnce can't run on this page.");
  return tab;
}

// Run a page function in every frame (injecting ApplyOnce first if needed).
async function runInTab(method, inject = true) {
  const tab = await activeTab();
  const call = async (allFrames) => {
    const target = { tabId: tab.id, allFrames };
    if (inject) await chrome.scripting.executeScript({ target, files: ['fields.js', 'resume.js', 'smarts.js', 'content.js'] });
    return chrome.scripting.executeScript({ target, func: (m) => (window.__jobFill ? window.__jobFill[m]() : null), args: [method] });
  };
  let results;
  try { results = await call(true); } catch { results = await call(false); }
  return results.filter((r) => r.result).map((r) => ({ frameId: r.frameId, ...r.result }));
}

// ---------- the three dots ----------
const tallyKey = (tabId) => `tally_${tabId}`;

function renderTally(t) {
  $('tally').hidden = false;
  $('nDirect').textContent = t.direct;
  $('nContext').textContent = t.context;
  $('nLeft').textContent = t.left;
  $('leftLabel').textContent = t.onlyRequired ? 'Required, left for you' : 'Left for you';
  $('jump').hidden = !t.left;
  $('jump').textContent = t.onlyRequired ? 'Go to the first required question' : 'Go to the first question left';
}

const sumLeft = (parts) => ({
  left: parts.reduce((a, p) => a + (p.left || 0), 0),
  onlyRequired: parts.some((p) => p.onlyRequired),
});

$('fill').addEventListener('click', async () => {
  $('fill').disabled = true;
  $('fill').textContent = 'Filling…';
  show('Working through the form. Dropdowns take a moment.');
  try {
    const tab = await activeTab();
    const parts = await runInTab('fill');
    const r = parts.reduce((a, p) => ({
      fields: a.fields + p.fields, filled: a.filled + p.filled,
      direct: a.direct + (p.direct || 0), context: a.context + (p.context || 0),
      resume: a.resume || p.resume,
    }), { fields: 0, filled: 0, direct: 0, context: 0, resume: false });
    Object.assign(r, sumLeft(parts));
    if (!r.fields && !r.resume) { show('No form fields found on this page.'); return; }
    const tally = { direct: r.direct, context: r.context, left: r.left, onlyRequired: r.onlyRequired, url: tab.url };
    await chrome.storage.session.set({ [tallyKey(tab.id)]: tally }).catch(() => {});
    renderTally(tally);
    const notes = [];
    if (r.resume) notes.push('Resume attached.');
    if (r.context) notes.push(`Check the ${r.context} with dashed outlines.`);
    if (!r.filled && !r.resume) notes.push('Nothing saved matches yet. Answer these yourself and submit, and they\'ll fill next time.');
    if (!r.left && r.filled) notes.push('Nothing left. Review, then submit.');
    show(notes.join(' '), notes.length ? 'ok' : '');
  } catch (e) {
    show(e.message || String(e), 'err');
  } finally {
    $('fill').disabled = false;
    $('fill').textContent = 'Fill this page';
    refreshCount();
  }
});

// Jump to the first question left: the top frame first, then embedded forms.
$('jump').addEventListener('click', async () => {
  try {
    const tab = await activeTab();
    const parts = (await runInTab('leftInfo', false)).filter((p) => p.left > 0).sort((a, b) => a.frameId - b.frameId);
    if (!parts.length) { renderTally({ ...(await savedTally(tab)), left: 0 }); show('Nothing left. Review, then submit.', 'ok'); return; }
    await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [parts[0].frameId] }, func: () => window.__jobFill.jump() });
    window.close(); // hand focus back to the page
  } catch (e) {
    show(e.message || String(e), 'err');
  }
});

async function savedTally(tab) {
  const t = (await chrome.storage.session.get(tallyKey(tab.id)).catch(() => ({})))[tallyKey(tab.id)];
  return t && t.url === tab.url ? t : null;
}

// Reopening the popup: show the last tally, with a fresh count of what's left.
async function restoreTally() {
  let tab;
  try { tab = await activeTab(); } catch { return; }
  const t = await savedTally(tab);
  if (!t) return;
  try {
    const parts = await runInTab('leftInfo', false);
    if (parts.length) Object.assign(t, sumLeft(parts));
  } catch { /* page reloaded or closed: keep the saved numbers */ }
  renderTally(t);
}

$('save').addEventListener('click', async () => {
  try {
    const parts = await runInTab('learn');
    const saved = parts.reduce((a, p) => a + (p.saved || 0), 0);
    const added = parts.reduce((a, p) => a + (p.added || 0), 0);
    const resume = parts.some((p) => p.resume);
    show(saved || resume ? `Saved ${plural(saved, 'answer')}${added ? ` (${added} new)` : ''}${resume ? ' and your resume' : ''}.` : 'No answers to save on this page.', saved || resume ? 'ok' : '');
  } catch (e) {
    show(e.message || String(e), 'err');
  }
  refreshCount();
});

$('autoLearn').addEventListener('change', async (e) => {
  const d = await getData();
  d.settings.autoLearn = e.target.checked;
  await chrome.storage.local.set({ [KEY]: d });
});

// Find connections. On LinkedIn the panel opens in the page. On other job
// sites, read the company here and open the panel in a new LinkedIn tab.
$('people').addEventListener('click', async () => {
  try {
    const tab = await activeTab();
    const target = { tabId: tab.id };
    await chrome.scripting.executeScript({ target, files: ['fields.js', 'smarts.js', 'connect.js'] });
    if (/(^|\.)linkedin\.com$/.test(new URL(tab.url).hostname)) {
      await chrome.scripting.executeScript({ target, func: () => window.__applyOnceConnect && window.__applyOnceConnect.open() });
      window.close();
      return;
    }
    const [{ result: job }] = await chrome.scripting.executeScript({ target, func: () => window.__applyOnceConnect && window.__applyOnceConnect.readJob() });
    if (!job || !job.company) { show("Couldn't tell which company this job is at.", 'err'); return; }
    const hash = encodeURIComponent(JSON.stringify({ company: job.company, title: job.title }));
    await chrome.tabs.create({ url: `https://www.linkedin.com/jobs/#applyonce-find=${hash}`, index: tab.index + 1 });
    window.close();
  } catch (e) {
    show(e.message || String(e), 'err');
  }
});

$('manage').addEventListener('click', () => chrome.runtime.openOptionsPage());

$('infoBtn').addEventListener('click', () => {
  const open = $('info').hidden;
  $('info').hidden = !open;
  $('infoBtn').setAttribute('aria-expanded', String(open));
});

async function refreshCount() {
  const d = await getData();
  const n = Object.keys(d.answers).length + Object.values(d.profile).filter(Boolean).length;
  const resume = (await chrome.storage.local.get(self.JF_RESUME_KEY))[self.JF_RESUME_KEY];
  $('count').textContent = `Saved here now: ${plural(n, 'answer')}${resume ? ' and your resume' : ', no resume yet'}.`;
  $('autoLearn').checked = d.settings.autoLearn !== false;
}
refreshCount();
restoreTally();
