// Minimal stand-in for the chrome.* APIs so the real extension scripts can be
// exercised on a plain web page. Storage lives in memory.
(() => {
  const mem = {};
  const msgListeners = [];
  const changeListeners = [];
  window.chrome = {
    storage: {
      local: {
        async get(k) { return { [k]: mem[k] ? JSON.parse(JSON.stringify(mem[k])) : undefined }; },
        async remove(k) {
          for (const key of [].concat(k)) { delete mem[key]; changeListeners.forEach((l) => l({ [key]: { newValue: undefined } })); }
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) {
            mem[k] = JSON.parse(JSON.stringify(v));
            changeListeners.forEach((l) => l({ [k]: { newValue: mem[k] } }));
          }
        },
      },
      onChanged: { addListener: (l) => changeListeners.push(l) },
    },
    runtime: {
      id: 'test-extension-id',
      lastError: undefined,
      onMessage: { addListener: (l) => msgListeners.push(l) },
      sendMessage(msg, cb) {
        if (cb) { msgListeners.forEach((l) => l(msg, {}, cb)); return; }
        return new Promise((resolve) => msgListeners.forEach((l) => l(msg, {}, resolve)));
      },
      openOptionsPage() {},
    },
  };
  window.__mem = mem;
})();
