const $ = (id) => document.getElementById(id);
const KEY = self.JF_STORE_KEY;
let data;

async function loadData() {
  const stored = (await chrome.storage.local.get(KEY))[KEY] || {};
  const d = self.JF_emptyData();
  Object.assign(d.settings, stored.settings);
  Object.assign(d.profile, stored.profile);
  Object.assign(d.answers, stored.answers);
  return d;
}

// Re-read before every write so we never clobber answers learned meanwhile.
async function update(mutator) {
  const d = await loadData();
  mutator(d);
  await chrome.storage.local.set({ [KEY]: d });
  data = d;
}

function el(tag, props = {}, children = []) {
  const n = Object.assign(document.createElement(tag), props);
  for (const c of [].concat(children)) n.append(c);
  return n;
}

function renderProfile() {
  const box = $('profile');
  box.replaceChildren();
  for (const f of self.JF_PROFILE_FIELDS) {
    const input = el('input', { value: data.profile[f.key] || '' });
    input.addEventListener('change', () => update((d) => { d.profile[f.key] = input.value.trim(); }));
    box.append(el('label', {}, [f.label, input]));
  }
}

function valueEditor(key, a) {
  if (a.kind === 'checkbox') {
    const sel = el('select', {}, [el('option', { value: 'true', textContent: 'Checked' }), el('option', { value: 'false', textContent: 'Unchecked' })]);
    sel.value = String(a.value === true);
    sel.addEventListener('change', () => update((d) => { d.answers[key].value = sel.value === 'true'; d.answers[key].updatedAt = Date.now(); }));
    return sel;
  }
  const isList = Array.isArray(a.value);
  const input = el('input', { value: isList ? a.value.join('; ') : a.value, title: isList ? 'Separate choices with ;' : '' });
  input.addEventListener('change', () => update((d) => {
    const v = input.value.trim();
    d.answers[key].value = isList ? v.split(';').map((s) => s.trim()).filter(Boolean) : v;
    d.answers[key].updatedAt = Date.now();
  }));
  return input;
}

function renderAnswers() {
  const q = self.JF_norm($('search').value);
  const entries = Object.entries(data.answers)
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
    .filter(([k, a]) => !q || k.includes(q) || self.JF_norm(String(a.value)).includes(q));
  $('answersTitle').textContent = `Learned answers (${Object.keys(data.answers).length})`;
  const box = $('answers');
  box.replaceChildren();
  if (!entries.length) {
    box.append(el('p', { className: 'empty', textContent: q ? 'No matches.' : 'Nothing learned yet. Fill out an application and submit it — your answers will show up here.' }));
    return;
  }
  for (const [key, a] of entries) {
    const del = el('button', { textContent: 'Delete', title: 'Forget this answer' });
    del.addEventListener('click', async () => { await update((d) => { delete d.answers[key]; }); renderAnswers(); });
    const when = a.updatedAt ? new Date(a.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
    const used = a.uses || 1;
    box.append(el('div', { className: 'row' }, [
      el('div', {}, [el('div', { className: 'q', textContent: a.question || key }), el('div', { className: 'meta', textContent: `Used ${used} ${used === 1 ? 'time' : 'times'}${when ? `, last on ${when}` : ''}` })]),
      el('div', { className: 'val' }, [valueEditor(key, a)]),
      del,
    ]));
  }
}

$('search').addEventListener('input', renderAnswers);

$('export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `applyonce-backup-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(a.href);
});

$('import').addEventListener('click', () => $('importFile').click());
$('importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (typeof parsed !== 'object' || (!parsed.profile && !parsed.answers)) throw new Error('Not an ApplyOnce backup.');
    await update((d) => {
      Object.assign(d.profile, parsed.profile);
      Object.assign(d.answers, parsed.answers);
    });
    $('backupMsg').textContent = 'Imported.';
    render();
  } catch (err) {
    $('backupMsg').textContent = 'Import failed: ' + err.message;
  }
  e.target.value = '';
});

$('wipe').addEventListener('click', async () => {
  if (!confirm('Delete your profile, resume, and every learned answer? This cannot be undone.')) return;
  await chrome.storage.local.set({ [KEY]: self.JF_emptyData() });
  await chrome.storage.local.remove(self.JF_RESUME_KEY);
  data = await loadData();
  $('backupMsg').textContent = 'Everything deleted.';
  render();
});

// ---------- resume ----------
const RESUME_KEY = self.JF_RESUME_KEY;
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

async function renderResume() {
  const r = (await chrome.storage.local.get(RESUME_KEY))[RESUME_KEY];
  $('resumeInfo').textContent = r ? `${r.name}, ${fmtSize(r.size)}, added ${new Date(r.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'No resume yet.';
  $('resumeUpload').textContent = r ? 'Replace' : 'Upload resume';
  $('resumeRemove').hidden = !r;
}

$('resumeUpload').addEventListener('click', () => $('resumeFile').click());
$('resumeFile').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > 5 * 1024 * 1024) { $('resumeInfo').textContent = 'That file is over 5 MB. Try a smaller PDF.'; return; }
  const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
  await chrome.storage.local.set({ [RESUME_KEY]: { name: f.name, type: f.type, size: f.size, dataUrl, updatedAt: Date.now() } });
  renderResume();
});
$('resumeRemove').addEventListener('click', async () => {
  await chrome.storage.local.remove(RESUME_KEY);
  renderResume();
});

// ---------- details read from the resume (editable) ----------
const DATA_KEY = self.JF_RESUME_DATA_KEY;
let details = null;

async function saveDetails() {
  details.edited = true;
  await chrome.storage.local.set({ [DATA_KEY]: details });
}

function field(label, value, onChange, opts = {}) {
  const input = opts.textarea ? el('textarea', { rows: 3, value: value || '' }) : el('input', { value: value || '', placeholder: opts.placeholder || '' });
  if (opts.textarea) input.value = value || '';
  input.addEventListener('change', () => { onChange(input.value.trim()); saveDetails(); });
  return el('label', { className: opts.wide ? 'wide' : '' }, [label, input]);
}

function checkbox(label, checked, onChange) {
  const input = el('input', { type: 'checkbox', checked: !!checked });
  input.addEventListener('change', () => { onChange(input.checked); saveDetails(); });
  return el('label', { className: 'check' }, [input, label]);
}

function removeBtn(list, i) {
  const b = el('button', { className: 'remove', textContent: 'Remove' });
  b.addEventListener('click', async () => { list.splice(i, 1); await saveDetails(); renderDetails(); });
  return b;
}

function renderDetails() {
  const sec = $('detailsSection');
  if (!details) { sec.hidden = true; return; }
  sec.hidden = false;
  const n = (k, w) => `${details[k].length} ${w}${details[k].length === 1 ? '' : 's'}`;
  $('detailsStatus').textContent =
    details.status === 'no-text' ? `Couldn't read text from ${details.source} (it may be a scanned image or an old .doc). Add your history by hand below, or upload a PDF/.docx.`
      : details.status === 'error' ? `Something went wrong reading ${details.source}. You can add your history by hand below.`
        : `Read from ${details.source}: ${n('experience', 'job')}, ${n('education', 'school')}, ${n('skills', 'skill')}. ${details.edited ? 'Includes your edits.' : ''}`;

  const jobs = $('jobs');
  jobs.replaceChildren();
  details.experience.forEach((j, i) => jobs.append(el('div', { className: 'card' }, [
    field('Job title', j.title, (v) => (j.title = v)),
    field('Company', j.company, (v) => (j.company = v)),
    field('Location', j.location, (v) => (j.location = v)),
    field('Start (MM/YYYY)', j.start, (v) => (j.start = v), { placeholder: '03/2021' }),
    field('End (MM/YYYY)', j.end, (v) => (j.end = v), { placeholder: 'blank if current' }),
    checkbox('I currently work here', j.current, (v) => (j.current = v)),
    field('Description', j.description, (v) => (j.description = v), { textarea: true, wide: true }),
    removeBtn(details.experience, i),
  ])));
  if (!details.experience.length) jobs.append(el('p', { className: 'empty', textContent: 'No jobs found.' }));

  const schools = $('schools');
  schools.replaceChildren();
  details.education.forEach((s, i) => schools.append(el('div', { className: 'card' }, [
    field('School', s.school, (v) => (s.school = v)),
    field('Degree', s.degree, (v) => { s.degree = v; s.level = self.JF_degreeLevel(v); }),
    field('Field of study', s.field, (v) => (s.field = v)),
    field('Start (MM/YYYY)', s.start, (v) => (s.start = v)),
    field('End / graduation (MM/YYYY)', s.end, (v) => (s.end = v)),
    field('GPA', s.gpa, (v) => (s.gpa = v)),
    removeBtn(details.education, i),
  ])));
  if (!details.education.length) schools.append(el('p', { className: 'empty', textContent: 'No schools found.' }));

  $('skills').value = (details.skills || []).join(', ');
}

$('skills').addEventListener('change', () => {
  details.skills = $('skills').value.split(',').map((s) => s.trim()).filter(Boolean);
  saveDetails();
});
$('addJob').addEventListener('click', async () => {
  details.experience.push({ title: '', company: '', location: '', start: '', end: '', current: false, description: '' });
  await saveDetails(); renderDetails();
});
$('addSchool').addEventListener('click', async () => {
  details.education.push({ school: '', degree: '', level: '', field: '', start: '', end: '', gpa: '' });
  await saveDetails(); renderDetails();
});
$('reread').addEventListener('click', async () => {
  if (details && details.edited && !confirm('Re-reading replaces your edits below with what is in the resume file. Continue?')) return;
  $('detailsStatus').textContent = 'Reading…';
  details = await chrome.runtime.sendMessage({ type: 'applyonce:readResume', force: true });
  renderDetails();
});

async function loadDetails() {
  details = (await chrome.storage.local.get(DATA_KEY))[DATA_KEY] || null;
  const resume = (await chrome.storage.local.get(RESUME_KEY))[RESUME_KEY];
  if (resume && (!details || details.sourceUpdatedAt !== resume.updatedAt)) {
    $('detailsSection').hidden = false;
    $('detailsStatus').textContent = 'Reading your resume…';
    details = await chrome.runtime.sendMessage({ type: 'applyonce:readResume' });
    data = await loadData(); // profile may have been filled from the resume
    renderProfile();
  }
  renderDetails();
}

// Refresh when the background finishes reading a new upload (unless you're mid-edit).
chrome.storage.onChanged.addListener(async (changes) => {
  const editing = document.activeElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName);
  if (changes[DATA_KEY] && !editing) {
    details = changes[DATA_KEY].newValue || null;
    renderDetails();
    data = await loadData();
    renderProfile();
  }
});

function renderSettings() { $('connectButton').checked = data.settings.connectButton !== false; }
$('connectButton').addEventListener('change', (e) => update((d) => { d.settings.connectButton = e.target.checked; }));

function render() { renderProfile(); renderSettings(); renderAnswers(); renderResume(); loadDetails(); }
loadData().then((d) => { data = d; render(); });
