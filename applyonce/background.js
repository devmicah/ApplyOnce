// Background worker:
//  1. Saves learned answers one at a time, so two frames (or a fast
//     double-click) can never overwrite each other's data.
//  2. Reads a newly uploaded resume (on this computer) into structured details:
//     contact info, work history, education, and skills.
if (typeof importScripts === 'function') importScripts('fields.js', 'resume.js');

(() => {
  const KEY = self.JF_STORE_KEY;
  const RESUME_KEY = self.JF_RESUME_KEY;
  const DATA_KEY = self.JF_RESUME_DATA_KEY;
  let queue = Promise.resolve();
  const serial = (fn) => (queue = queue.then(fn, fn));

  async function getData() {
    const stored = (await chrome.storage.local.get(KEY))[KEY] || {};
    return {
      settings: Object.assign({ autoLearn: true }, stored.settings),
      profile: Object.assign({}, stored.profile),
      answers: Object.assign({}, stored.answers),
    };
  }

  async function merge(entries) {
    const data = await getData();
    let saved = 0, added = 0;
    const now = Date.now();
    for (const e of entries || []) {
      if (!e || e.value === '' || e.value == null) continue;
      if (e.profileKey) {
        if (!data.profile[e.profileKey]) added++;
        data.profile[e.profileKey] = e.value;
      } else {
        if (!e.key) continue;
        const prev = data.answers[e.key];
        if (!prev) added++;
        data.answers[e.key] = {
          question: e.question,
          value: e.value,
          kind: e.kind,
          updatedAt: now,
          uses: ((prev && prev.uses) || 0) + 1,
        };
      }
      saved++;
    }
    await chrome.storage.local.set({ [KEY]: data });
    return { saved, added };
  }

  // ---------- resume reading ----------
  function dataUrlToBytes(dataUrl) {
    const bin = atob(String(dataUrl).split(',')[1] || '');
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  async function readResume(force = false) {
    const resume = (await chrome.storage.local.get(RESUME_KEY))[RESUME_KEY];
    const existing = (await chrome.storage.local.get(DATA_KEY))[DATA_KEY];
    if (!resume) return existing || null;
    if (!force && existing && existing.sourceUpdatedAt === resume.updatedAt) return existing;

    let parsed = null, status = 'ok';
    try {
      const text = await self.JF_extractResumeText(dataUrlToBytes(resume.dataUrl), resume.name, resume.type);
      if (text.replace(/\s/g, '').length < 80) status = 'no-text'; // scanned image or unsupported (.doc)
      else parsed = self.JF_parseResumeText(text);
    } catch (e) {
      status = 'error';
    }
    const empty = { contact: {}, experience: [], education: [], skills: [] };
    const details = Object.assign({ source: resume.name, sourceUpdatedAt: resume.updatedAt, parsedAt: Date.now(), status, edited: false }, empty, parsed || {});
    await chrome.storage.local.set({ [DATA_KEY]: details });

    // Fill profile fields you haven't set yet. Never overwrites.
    if (parsed) {
      const data = await getData();
      let changed = false;
      for (const [k, v] of Object.entries(parsed.contact || {})) {
        if (v && !data.profile[k] && self.JF_PROFILE_FIELDS.some((f) => f.key === k)) { data.profile[k] = v; changed = true; }
      }
      if (changed) await chrome.storage.local.set({ [KEY]: data });
    }
    return details;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if ((area === 'local' || area === undefined) && changes[RESUME_KEY]) {
      if (changes[RESUME_KEY].newValue) serial(() => readResume(false));
      else chrome.storage.local.remove(DATA_KEY);
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'applyonce:learn') {
      serial(() => merge(msg.entries)).then(sendResponse, (err) => sendResponse({ error: String(err) }));
      return true; // async response
    }
    if (msg && msg.type === 'applyonce:readResume') {
      serial(() => readResume(!!msg.force)).then(sendResponse, (err) => sendResponse({ error: String(err) }));
      return true;
    }
  });
})();
