// ApplyOnce resume reader. Runs fully on this computer, with no libraries and no network.
//   JF_extractResumeText(bytes, fileName, mimeType) -> Promise<string>
//   JF_parseResumeText(text) -> { contact, experience[], education[], skills[] }
// Loaded by the background worker (importScripts), the manage page, and tests.
(() => {
  // ======================================================================
  // Text extraction
  // ======================================================================
  const latin1 = (b, s = 0, e = b.length) => {
    let out = '';
    for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192)));
    return out;
  };

  async function inflate(bytes, format = 'deflate') {
    const ds = new DecompressionStream(format);
    const w = ds.writable.getWriter();
    w.write(bytes).catch(() => {});
    w.close().catch(() => {});
    const r = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        chunks.push(value);
        total += value.length;
      }
    } catch (e) { /* keep whatever decompressed before the error */ }
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  // ---------- tiny PDF object parser ----------
  const DELIM = /[\s\0\/\[\]<>(){}%]/;
  function skipWs(s, i) {
    for (;;) {
      while (i < s.length && (s[i] === ' ' || s[i] === '\n' || s[i] === '\r' || s[i] === '\t' || s[i] === '\f' || s[i] === '\0')) i++;
      if (s[i] === '%') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
      return i;
    }
  }
  const REF_RE = /\s+(\d+)\s+R(?![A-Za-z])/y;

  function parseLiteral(s, i) { // s[i] === '('
    let depth = 1, out = '';
    i++;
    while (i < s.length && depth) {
      const c = s[i];
      if (c === '\\') {
        const n = s[i + 1];
        const esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
        if (n in esc) { out += esc[n]; i += 2; }
        else if (/[0-7]/.test(n)) { let o = ''; let j = i + 1; while (j < i + 4 && /[0-7]/.test(s[j])) o += s[j++]; out += String.fromCharCode(parseInt(o, 8) & 255); i = j; }
        else if (n === '\r') { i += s[i + 2] === '\n' ? 3 : 2; }
        else if (n === '\n') { i += 2; }
        else { out += n || ''; i += 2; }
        continue;
      }
      if (c === '(') depth++;
      if (c === ')' && --depth === 0) { i++; break; }
      out += c;
      i++;
    }
    return [{ str: out }, i];
  }

  function parseValue(s, i) {
    i = skipWs(s, i);
    const c = s[i];
    if (c === '<' && s[i + 1] === '<') {
      i += 2;
      const d = {};
      for (let guard = 0; guard < 10000; guard++) {
        i = skipWs(s, i);
        if (i >= s.length) break;
        if (s[i] === '>' && s[i + 1] === '>') { i += 2; break; }
        const [k, ki] = parseValue(s, i);
        const [v, vi] = parseValue(s, ki);
        i = vi;
        if (typeof k === 'string' && k[0] === '/') d[k.slice(1)] = v;
        if (vi <= ki && ki <= i) i++;
      }
      return [d, i];
    }
    if (c === '[') {
      i++;
      const a = [];
      for (let guard = 0; guard < 100000; guard++) {
        i = skipWs(s, i);
        if (i >= s.length) break;
        if (s[i] === ']') { i++; break; }
        const [v, ni] = parseValue(s, i);
        a.push(v);
        i = ni > i ? ni : i + 1;
      }
      return [a, i];
    }
    if (c === '/') {
      let j = i + 1;
      while (j < s.length && !DELIM.test(s[j])) j++;
      return [s.slice(i, j).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), j];
    }
    if (c === '(') return parseLiteral(s, i);
    if (c === '<') {
      const j = s.indexOf('>', i);
      let hex = s.slice(i + 1, j < 0 ? s.length : j).replace(/[^0-9a-fA-F]/g, '');
      if (hex.length % 2) hex += '0';
      let str = '';
      for (let k = 0; k < hex.length; k += 2) str += String.fromCharCode(parseInt(hex.substr(k, 2), 16));
      return [{ str }, j < 0 ? s.length : j + 1];
    }
    let j = i;
    while (j < s.length && !DELIM.test(s[j])) j++;
    if (j === i) return [null, i + 1];
    const tok = s.slice(i, j);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) {
      if (/^\d+$/.test(tok)) {
        REF_RE.lastIndex = j;
        const m = REF_RE.exec(s);
        if (m) return [{ ref: +tok }, REF_RE.lastIndex];
      }
      return [parseFloat(tok), j];
    }
    if (tok === 'true') return [true, j];
    if (tok === 'false') return [false, j];
    if (tok === 'null') return [null, j];
    return [{ op: tok }, j];
  }

  // ---------- PDF document ----------
  async function pdfText(bytes) {
    const raw = latin1(bytes);
    const objs = new Map(); // num -> { v, s, e } (s/e = stream byte range)
    const OBJ_RE = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = OBJ_RE.exec(raw))) {
      let v, i;
      try { [v, i] = parseValue(raw, m.index + m[0].length); } catch (e) { continue; }
      const rec = { v };
      const k = skipWs(raw, i);
      if (raw.startsWith('stream', k)) {
        let s = k + 6;
        if (raw[s] === '\r') s++;
        if (raw[s] === '\n') s++;
        let e = -1;
        const len = v && typeof v.Length === 'number' ? v.Length : -1;
        if (len >= 0 && raw.startsWith('endstream', skipWs(raw, s + len))) e = s + len;
        if (e < 0) {
          e = raw.indexOf('endstream', s);
          if (e < 0) e = raw.length;
          while (e > s && (raw[e - 1] === '\n' || raw[e - 1] === '\r')) e--;
        }
        rec.s = s; rec.e = e;
        OBJ_RE.lastIndex = e;
      }
      objs.set(+m[1], rec);
    }

    const R = (v) => {
      for (let n = 0; v && typeof v === 'object' && 'ref' in v && n < 10; n++) {
        const o = objs.get(v.ref);
        v = o ? o.v : null;
      }
      return v;
    };
    const recOf = (v) => (v && typeof v === 'object' && 'ref' in v ? objs.get(v.ref) : null);

    async function streamBytes(rec) {
      if (!rec || rec.s == null) return null;
      let data = bytes.subarray(rec.s, rec.e);
      let filters = R(rec.v && rec.v.Filter);
      filters = filters == null ? [] : Array.isArray(filters) ? filters.map(R) : [filters];
      for (const f of filters) {
        if (f === '/FlateDecode' || f === '/Fl') data = await inflate(data);
        else return null; // images & exotic filters: no text there
      }
      return data;
    }

    // Objects packed inside object streams (PDF 1.5+, e.g. Word exports).
    for (const rec of [...objs.values()]) {
      if (!rec.v || rec.v.Type !== '/ObjStm') continue;
      const data = await streamBytes(rec);
      if (!data) continue;
      const s = latin1(data);
      const n = R(rec.v.N) || 0, first = R(rec.v.First) || 0;
      const head = s.slice(0, first).trim().split(/\s+/).map(Number);
      for (let k = 0; k < n; k++) {
        const num = head[2 * k], off = head[2 * k + 1];
        if (objs.has(num)) continue;
        try { objs.set(num, { v: parseValue(s, first + off)[0] }); } catch (e) { /* skip */ }
      }
    }

    // Pages, in reading order.
    const pages = [];
    const walk = (node, inherited, depth) => {
      node = R(node);
      if (!node || depth > 30) return;
      const res = node.Resources || inherited;
      if (node.Type === '/Pages' || Array.isArray(R(node.Kids))) (R(node.Kids) || []).forEach((k) => walk(k, res, depth + 1));
      else pages.push({ node, res });
    };
    const catalog = [...objs.values()].map((o) => o.v).find((v) => v && v.Type === '/Catalog');
    if (catalog) walk(catalog.Pages, null, 0);
    if (!pages.length) for (const o of objs.values()) if (o.v && o.v.Type === '/Page') pages.push({ node: o.v, res: o.v.Resources });

    const fontCache = new Map();
    async function getFont(ref) {
      const key = ref && ref.ref != null ? ref.ref : null;
      if (key != null && fontCache.has(key)) return fontCache.get(key);
      const f = await makeFont(R(ref) || {});
      if (key != null) fontCache.set(key, f);
      return f;
    }

    async function makeFont(fd) {
      const f = { codeLen: 1, map: null, widths: new Map(), dw: 0, diff: null, type0: fd.Subtype === '/Type0' };
      if (f.type0) {
        f.codeLen = 2;
        const desc = R((R(fd.DescendantFonts) || [])[0]) || {};
        f.dw = R(desc.DW) || 1000;
        const W = R(desc.W) || [];
        for (let i = 0; i < W.length;) {
          const a = R(W[i]), b = R(W[i + 1]);
          if (Array.isArray(b)) { b.forEach((w, k) => f.widths.set(a + k, R(w))); i += 2; }
          else { const w = R(W[i + 2]); for (let c = a; c <= b && c - a < 65536; c++) f.widths.set(c, w); i += 3; }
        }
      } else {
        const first = R(fd.FirstChar) || 0;
        (R(fd.Widths) || []).forEach((w, k) => f.widths.set(first + k, R(w)));
        const fdesc = R(fd.FontDescriptor);
        f.dw = (fdesc && R(fdesc.MissingWidth)) || 500;
        const enc = R(fd.Encoding);
        if (enc === '/MacRomanEncoding' || (enc && R(enc.BaseEncoding) === '/MacRomanEncoding')) f.mac = true;
        if (enc && typeof enc === 'object' && Array.isArray(R(enc.Differences))) {
          f.diff = new Map();
          let code = 0;
          for (const d of R(enc.Differences)) {
            const v = R(d);
            if (typeof v === 'number') code = v;
            else if (typeof v === 'string') f.diff.set(code++, GLYPHS[v.slice(1)] || (v.length === 2 ? v[1] : ''));
          }
        }
      }
      const tu = recOf(fd.ToUnicode);
      if (tu) {
        const data = await streamBytes(tu);
        if (data) {
          const cm = parseCMap(latin1(data));
          f.map = cm.map;
          if (f.type0 && cm.codeLen) f.codeLen = cm.codeLen;
        }
      }
      return f;
    }

    const allText = [];
    for (const p of pages) {
      const items = [];
      const contents = R(p.node.Contents);
      const parts = Array.isArray(contents) ? contents : [p.node.Contents];
      let content = '';
      for (const c of parts) {
        const data = await streamBytes(recOf(c));
        if (data) content += latin1(data) + '\n';
      }
      await runContent(content, R(p.res) || {}, [1, 0, 0, 1, 0, 0], items, 0);
      allText.push(itemsToText(items));
    }
    return allText.join('\n\n');

    // ---------- content stream interpreter (text only) ----------
    async function runContent(s, res, ctm0, items, depth) {
      if (depth > 3) return;
      const fontsDict = R(res.Font) || {};
      const xobjs = R(res.XObject) || {};
      let ctm = ctm0.slice();
      const gstack = [];
      let tm = [1, 0, 0, 1, 0, 0], tlm = tm.slice();
      let font = null, size = 0, Tc = 0, Tw = 0, Th = 1, TL = 0, rise = 0;
      let ops = [];
      let i = 0;
      const n = s.length;

      const show = (str) => {
        if (!font) return;
        const trm0 = mul([size * Th, 0, 0, size, 0, rise], mul(tm, ctm));
        const esize = Math.hypot(trm0[2], trm0[3]) || size;
        let text = '';
        for (let k = 0; k < str.length;) {
          let code;
          if (font.codeLen === 2) { code = (str.charCodeAt(k) << 8) | (str.charCodeAt(k + 1) || 0); k += 2; }
          else { code = str.charCodeAt(k); k += 1; }
          let ch = font.map && font.map.has(code) ? font.map.get(code)
            : font.diff && font.diff.has(code) ? font.diff.get(code)
              : font.codeLen === 2 ? '' : font.mac && code >= 128 ? MAC_ROMAN[code - 128] : (WIN_ANSI[code] || String.fromCharCode(code));
          text += ch;
          const w = font.widths.has(code) ? font.widths.get(code) : font.dw;
          const tx = ((w / 1000) * size + Tc + (font.codeLen === 1 && code === 32 ? Tw : 0)) * Th;
          tm = mul([1, 0, 0, 1, tx, 0], tm);
        }
        const trm1 = mul([size * Th, 0, 0, size, 0, rise], mul(tm, ctm));
        if (text) items.push({ x: trm0[4], y: trm0[5], endX: trm1[4], size: esize, text });
      };

      while (i < n) {
        i = skipWs(s, i);
        if (i >= n) break;
        const c = s[i];
        if (c === '/' || c === '[' || c === '(' || c === '<' || c === '+' || c === '-' || c === '.' || (c >= '0' && c <= '9')) {
          const [v, ni] = parseValue(s, i);
          ops.push(v);
          i = ni > i ? ni : i + 1;
          continue;
        }
        let j = i;
        while (j < n && !DELIM.test(s[j])) j++;
        if (j === i) { i++; continue; }
        const op = s.slice(i, j);
        i = j;
        const num = (k) => (typeof ops[k] === 'number' ? ops[k] : 0);
        switch (op) {
          case 'BI': { const e = s.indexOf('EI', s.indexOf('ID', i)); i = e < 0 ? n : e + 2; break; }
          case 'q': gstack.push(ctm.slice()); break;
          case 'Q': if (gstack.length) ctm = gstack.pop(); break;
          case 'cm': if (ops.length >= 6) ctm = mul(ops.slice(-6).map(Number), ctm); break;
          case 'BT': tm = [1, 0, 0, 1, 0, 0]; tlm = tm.slice(); break;
          case 'Tf': { const name = ops[ops.length - 2]; size = num(ops.length - 1); font = typeof name === 'string' && fontsDict[name.slice(1)] ? await getFont(fontsDict[name.slice(1)]) : null; break; }
          case 'Tc': Tc = num(ops.length - 1); break;
          case 'Tw': Tw = num(ops.length - 1); break;
          case 'Tz': Th = num(ops.length - 1) / 100; break;
          case 'TL': TL = num(ops.length - 1); break;
          case 'Ts': rise = num(ops.length - 1); break;
          case 'Td': tlm = mul([1, 0, 0, 1, num(ops.length - 2), num(ops.length - 1)], tlm); tm = tlm.slice(); break;
          case 'TD': TL = -num(ops.length - 1); tlm = mul([1, 0, 0, 1, num(ops.length - 2), num(ops.length - 1)], tlm); tm = tlm.slice(); break;
          case 'Tm': if (ops.length >= 6) { tlm = ops.slice(-6).map(Number); tm = tlm.slice(); } break;
          case 'T*': tlm = mul([1, 0, 0, 1, 0, -TL], tlm); tm = tlm.slice(); break;
          case 'Tj': { const v = ops[ops.length - 1]; if (v && v.str != null) show(v.str); break; }
          case "'": { tlm = mul([1, 0, 0, 1, 0, -TL], tlm); tm = tlm.slice(); const v = ops[ops.length - 1]; if (v && v.str != null) show(v.str); break; }
          case '"': { Tw = num(ops.length - 3); Tc = num(ops.length - 2); tlm = mul([1, 0, 0, 1, 0, -TL], tlm); tm = tlm.slice(); const v = ops[ops.length - 1]; if (v && v.str != null) show(v.str); break; }
          case 'TJ': {
            const arr = ops[ops.length - 1];
            if (Array.isArray(arr)) for (const el of arr) {
              if (el && el.str != null) show(el.str);
              else if (typeof el === 'number') tm = mul([1, 0, 0, 1, (-el / 1000) * size * Th, 0], tm);
            }
            break;
          }
          case 'Do': {
            const name = ops[ops.length - 1];
            const ref = typeof name === 'string' ? xobjs[name.slice(1)] : null;
            const rec = recOf(ref);
            if (rec && rec.v && rec.v.Subtype === '/Form') {
              const data = await streamBytes(rec);
              const mtx = (R(rec.v.Matrix) || [1, 0, 0, 1, 0, 0]).map(Number);
              if (data) await runContent(latin1(data), R(rec.v.Resources) || res, mul(mtx, ctm), items, depth + 1);
            }
            break;
          }
        }
        ops = [];
      }
    }
  }

  function mul(a, b) {
    return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
      a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
  }

  // Rebuild lines from positioned text runs (top to bottom, left to right).
  function itemsToText(items) {
    items = items.filter((it) => it.text.replace(/\s/g, ''));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const line = lines[lines.length - 1];
      if (line && Math.abs(line.y - it.y) <= Math.max(1.5, 0.45 * Math.min(line.size, it.size))) line.items.push(it);
      else lines.push({ y: it.y, size: it.size, items: [it] });
    }
    let out = '', prevY = null, prevSize = 0;
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      let s = '', prev = null;
      for (const it of line.items) {
        if (prev) {
          const gap = it.x - prev.endX;
          if (gap > it.size * 2) s += '   ';
          else if (gap > it.size * 0.15 && !/\s$/.test(s) && !/^\s/.test(it.text)) s += ' ';
        }
        s += it.text;
        prev = it;
      }
      if (prevY != null && prevY - line.y > Math.max(prevSize, line.size) * 1.9) out += '\n';
      out += s.replace(/[ \t]+$/, '') + '\n';
      prevY = line.y;
      prevSize = line.size;
    }
    return out;
  }

  function parseCMap(str) {
    const map = new Map();
    let codeLen = 0;
    const cs = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(str);
    if (cs) { const m = /<([0-9a-fA-F]+)>/.exec(cs[1]); if (m) codeLen = m[1].length / 2; }
    const hex = (h) => {
      if (h.length <= 2) return String.fromCharCode(parseInt(h || '0', 16));
      let s = '';
      for (let i = 0; i + 4 <= h.length; i += 4) s += String.fromCharCode(parseInt(h.substr(i, 4), 16));
      return s;
    };
    for (const blk of str.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), hex(m[2]));
    }
    for (const blk of str.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
      for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]*)>|\[([^\]]*)\])/g)) {
        const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
        if (m[3] !== undefined) {
          const base = hex(m[3]);
          for (let c = lo; c <= hi && c - lo < 65536; c++) {
            map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo)));
          }
        } else {
          [...m[4].matchAll(/<([0-9a-fA-F]*)>/g)].forEach((x, k) => map.set(lo + k, hex(x[1])));
        }
      }
    }
    return { map, codeLen };
  }

  const WIN_ANSI = { 128: '€', 130: '‚', 131: 'ƒ', 132: '„', 133: '…', 134: '†', 135: '‡', 136: 'ˆ', 137: '‰', 138: 'Š', 139: '‹', 140: 'Œ', 142: 'Ž',
    145: '‘', 146: '’', 147: '“', 148: '”', 149: '•', 150: '–', 151: '—', 152: '˜', 153: '™', 154: 'š', 155: '›', 156: 'œ', 158: 'ž', 159: 'Ÿ', 160: ' ' };
  const MAC_ROMAN = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uF8FFÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ';
  const GLYPHS = { space: ' ', period: '.', comma: ',', colon: ':', semicolon: ';', hyphen: '-', endash: '–', emdash: '—', bullet: '•',
    quoteright: '’', quoteleft: '‘', quotedblleft: '“', quotedblright: '”', quotesingle: "'", parenleft: '(', parenright: ')', slash: '/',
    at: '@', ampersand: '&', plus: '+', numbersign: '#', percent: '%', bar: '|', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi',
    zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', underscore: '_', asterisk: '*' };

  // ---------- Word (.docx) ----------
  async function unzipEntry(bytes, name) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    for (let k = 0; k < count && p + 46 <= bytes.length; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const loff = dv.getUint32(p + 42, true);
      if (latin1(bytes, p + 46, p + 46 + nlen) === name) {
        const start = loff + 30 + dv.getUint16(loff + 26, true) + dv.getUint16(loff + 28, true);
        const data = bytes.subarray(start, start + csize);
        return method === 0 ? data : method === 8 ? inflate(data, 'deflate-raw') : null;
      }
      p += 46 + nlen + xlen + clen;
    }
    return null;
  }

  const decodeEntities = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');

  async function docxText(bytes) {
    const xml = await unzipEntry(bytes, 'word/document.xml');
    if (!xml) return '';
    const s = new TextDecoder().decode(xml);
    return decodeEntities(s
      .replace(/<w:tab\/>/g, '\t').replace(/<w:(br|cr)\/>/g, '\n')
      .replace(/<\/w:tc>/g, '\t').replace(/<\/w:p>/g, '\n')
      .replace(/<w:numPr>/g, '• ')
      .replace(/<[^>]+>/g, ''))
      .replace(/[ \t]*\t[ \t]*/g, '   ');
  }

  function rtfText(s) {
    return s.replace(/\{\\\*[^{}]*\}/g, '').replace(/\\par[d]?\b ?/g, '\n').replace(/\\tab\b ?/g, '   ')
      .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\u(-?\d+)\??/g, (_, d) => String.fromCharCode((+d + 65536) % 65536))
      .replace(/\\[a-z]+-?\d* ?/gi, '').replace(/[{}]/g, '');
  }

  self.JF_extractResumeText = async function (bytes, name = '', type = '') {
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const head = latin1(bytes, 0, Math.min(8, bytes.length));
    let text = '';
    if (head.startsWith('%PDF') || /\.pdf$/i.test(name)) text = await pdfText(bytes);
    else if (head.startsWith('PK') || /\.docx$/i.test(name)) text = await docxText(bytes);
    else if (head.startsWith('{\\rtf') || /\.rtf$/i.test(name)) text = rtfText(latin1(bytes));
    else if (/^text\//.test(type) || /\.(txt|md)$/i.test(name)) text = new TextDecoder().decode(bytes);
    return text.replace(/ /g, ' ').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  };

  // ======================================================================
  // Structure parsing
  // ======================================================================
  const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|fall|autumn|winter)\\.?';
  const YEAR = '(?:19|20)\\d{2}';
  const DATE = `(?:${MON}\\s*'?,?\\s*${YEAR}|(?:0?[1-9]|1[0-2])\\s*[/.-]\\s*${YEAR}|${YEAR})`;
  const PRESENT = '(?:present|current(?:ly)?|now|today|ongoing)';
  const RANGE_RE = new RegExp(`(${DATE})\\s*(?:-|–|—|−|to|until|through|thru|~)\\s*(${DATE}|${PRESENT})\\b`, 'i');
  const SINGLE_RE = new RegExp(`(?:(expected|anticipated|graduat(?:ed|ion|ing)|class of)\\s*:?\\s*)?(${DATE})(?![\\d/])`, 'i');
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, spring: 3, summer: 6, fall: 9, autumn: 9, winter: 12 };
  const LOC_RE = /\b([A-Z][a-zA-Z.'-]+(?: [A-Z][a-zA-Z.'-]+){0,3}),\s*([A-Z]{2}|[A-Z][a-z]+(?: [A-Z][a-z]+)?)\b(?:\s+\d{5})?|\b(Remote|Hybrid)\b/;
  const US_STATES = /^(A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]|Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New \w+|North \w+|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South \w+|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming)$/;
  const COUNTRIES = /^(USA|US|U\.S\.A?\.?|United States|Canada|Mexico|United Kingdom|UK|England|Scotland|Ireland|France|Germany|Spain|Portugal|Italy|Netherlands|Belgium|Switzerland|Austria|Sweden|Norway|Denmark|Finland|Poland|Israel|India|China|Japan|Korea|South Korea|Singapore|Australia|New Zealand|Brazil|Argentina|Chile|Colombia|Nigeria|Kenya|South Africa|Philippines|Vietnam|Indonesia|Pakistan|Egypt|UAE|Turkey|Greece|Ontario|Quebec|British Columbia)$/;
  const BULLET_RE = /^[•●▪◦‣⁃∙■►➢\-*–·»>]\s*/;
  const TITLE_WORDS = /\b(engineer(ing)?|developer|programmer|manager|intern(ship)?|analyst|designer|scientist|consultant|director|lead|specialist|coordinator|assistant|associate|officer|administrator|architect|president|founder|co-?founder|head|vp|representative|technician|researcher|teacher|tutor|instructor|professor|lecturer|nurse|accountant|clerk|cashier|editor|writer|strategist|advisor|partner|owner|executive|supervisor|agent|recruiter|operator|fellow|volunteer|chair|captain|ambassador|cto|ceo|cfo|coo|sde|swe|principal|senior|junior|sr|jr|staff|trainee|apprentice|contractor|freelance(r)?)\b/i;
  const COMPANY_WORDS = /\b(inc|llc|l\.l\.c|ltd|corp|corporation|company|co(?!-)|group|labs?|technologies|technology|systems|solutions|university|college|institute|bank|hospital|studios?|agency|partners|ventures|capital|foundation|software|consulting|services|international|global|holdings|industries|enterprises)\b\.?/i;
  const SCHOOL_RE = /\b(university|college|institute|school|academy|polytechnic|conservatory|universidad|universit[eéà]|hochschule)\b/i;
  const DEGREE_LONG = /\b(bachelor(?:'?s)?|master(?:'?s)?|associate(?:'?s)?|doctor(?:ate)?|ph\.?\s?d\.?|m\.?b\.?a\.?|high school diploma|diploma|ged|certificate)\b[^,\n|]*/i;
  const DEGREE_SHORT = /\b((?:[ABM]\.)(?:[A-Z][a-z]?\.){1,3}|B\.\s?S\.?|B\.\s?A\.?|M\.\s?S\.?|M\.\s?A\.?|B\.?Sc\.?|M\.?Sc\.?|BS|BA|MS|MA|BEng|MEng|BFA|MFA|BBA|JD|MD|AA|AS|AAS|BSE|BSEE|BSCS)(?![A-Za-z])(?=\s+(?:in\s+)?[A-Z(]|\s*[,|]|\s*$)[^,\n|]*/;
  const GPA_RE = /\bGPA\s*[:\-]?\s*([0-4]\.\d{1,2})|\b([0-4]\.\d{1,2})\s*(?:\/\s*4(?:\.0+)?)?\s*GPA\b/i;

  const SECTIONS = [
    ['experience', /^((professional|work|relevant|employment|career|industry|research|engineering|technical) )?(experience|employment)( history)?$|^(work|employment|career|professional) (history|background)$/],
    ['education', /^(education|academic background|academics|education and training|educational background|education and certifications)$/],
    ['skills', /^((technical|core|key|relevant|professional|additional) )?(skills|competencies|technologies|tools|skill set)( and (tools|technologies|interests|abilities|languages|certifications))?$|^skills summary$|^technical proficiencies$/],
    ['other', /^(personal |selected |academic |side |key )?projects?$|^certifications?( and licenses)?$|^licenses( and certifications)?$|^awards?( and honors)?$|^honors( and awards)?$|^publications$|^volunteer(ing)?( work| experience)?$|^leadership( and activities| experience)?$|^activities$|^interests$|^languages$|^(professional )?summary$|^profile$|^objective$|^about( me)?$|^references$|^achievements$|^(relevant )?course ?work$|^courses$|^extracurricular( activities)?$|^hobbies$|^community involvement$/],
  ];

  function headingOf(line) {
    const t = line.trim().replace(/:$/, '');
    if (!t || t.length > 45 || /\d{4}|@/.test(t)) return null;
    const k = t.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
    for (const [name, re] of SECTIONS) if (re.test(k)) return name;
    return null;
  }

  function fmtDate(raw) {
    if (!raw) return '';
    const s = raw.toLowerCase();
    if (new RegExp(`^${PRESENT}$`, 'i').test(s.trim())) return '';
    const y = (s.match(new RegExp(YEAR)) || [])[0];
    if (!y) return '';
    const mm = s.match(/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)/);
    if (mm) return String(MONTHS[mm[1]]).padStart(2, '0') + '/' + y;
    const num = s.match(/^(0?[1-9]|1[0-2])\s*[/.-]/);
    if (num) return num[1].padStart(2, '0') + '/' + y;
    return y;
  }

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^[\s,|•·–—:-]+|[\s,|•·–—:-]+$/g, '').trim();
  const titleCase = (s) => (s === s.toUpperCase() && /[A-Z]{2}/.test(s) && /\s/.test(s) ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : s);
  const isDescLine = (l) => BULLET_RE.test(l) || l.length > 95 || (/[.;]$/.test(l) && l.split(/\s+/).length >= 5 && !RANGE_RE.test(l));
  const hasDate = (l) => RANGE_RE.test(l) || new RegExp(`(^|\\s)${DATE}(\\s|$)`, 'i').test(l);

  function findLocation(text) {
    const re = new RegExp(LOC_RE.source, 'g');
    let m;
    while ((m = re.exec(text))) {
      if (m[3]) return { text: m[0], value: m[3] };
      if (US_STATES.test(m[2]) || COUNTRIES.test(m[2])) {
        // "University of California, Berkeley, CA": the city is the last word(s) before the state.
        const city = m[1].split(' ').filter((w, i, a) => i >= a.length - 2 && !/^(of|at|in)$/i.test(w));
        const cityText = SCHOOL_RE.test(m[1]) || TITLE_WORDS.test(m[1]) ? city.slice(-1).join(' ') : m[1];
        const full = cityText + ', ' + m[2];
        return { text: text.includes(full) ? full : m[0], value: full };
      }
    }
    return null;
  }

  // Split a section into entries. A new entry starts at a header line (not a
  // bullet) when it, or one of the next two header lines, carries a date.
  function splitEntries(lines, needsDate = true) {
    const entries = [];
    let cur = null, mode = 'head';
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (isDescLine(l)) {
        if (!cur) { cur = { head: [], body: [] }; entries.push(cur); }
        if (!BULLET_RE.test(l) && mode === 'body' && cur.body.length && /^[a-z(]/.test(l)) cur.body[cur.body.length - 1] += ' ' + l;
        else cur.body.push(l.replace(BULLET_RE, ''));
        mode = 'body';
        continue;
      }
      const look = [l];
      for (let k = i + 1; k < lines.length && look.length < 4 && !isDescLine(lines[k]); k++) look.push(lines[k]);
      const startsEntry = !cur || (mode === 'body' && (!needsDate || look.some(hasDate))) || (mode === 'head' && cur.head.length >= 5);
      if (startsEntry) { cur = { head: [l], body: [] }; entries.push(cur); mode = 'head'; }
      else if (mode === 'head') cur.head.push(l);
      else if (cur.body.length && /^[a-z(]/.test(l)) cur.body[cur.body.length - 1] += ' ' + l;
      else cur.body.push(l);
    }
    return entries.filter((e) => e.head.length);
  }

  function splitPieces(text) {
    return text
      .split(/\n|\s{3,}|\t|\s+[|•·]\s+|\s+[–—]\s+|\s+-\s+|,\s+(?!(?:inc|llc|ltd|corp|co)\b\.?)/i)
      .map(clean)
      .filter((p) => p && /[a-z]/i.test(p));
  }

  function parseExperience(lines) {
    const jobs = [];
    for (const e of splitEntries(lines, true)) {
      let text = e.head.join('\n');
      const job = { title: '', company: '', location: '', start: '', end: '', current: false, description: '' };
      const r = RANGE_RE.exec(text);
      if (r) {
        job.start = fmtDate(r[1]);
        job.current = new RegExp(`^${PRESENT}$`, 'i').test(r[2].trim());
        job.end = job.current ? '' : fmtDate(r[2]);
        text = text.replace(r[0], '\n');
      } else {
        const sd = SINGLE_RE.exec(text);
        if (sd) { job.start = job.end = fmtDate(sd[2]); text = text.replace(sd[0], '\n'); } // e.g. "Summer 2017"
      }
      const loc = findLocation(text);
      if (loc) { job.location = loc.value; text = text.replace(loc.text, '\n'); }
      const mode = text.match(/\((remote|hybrid|on-?site)\)/i);
      if (mode) { if (job.location && !/remote|hybrid/i.test(job.location)) job.location += ` (${mode[1]})`; text = text.replace(mode[0], ' '); }
      text = text.replace(/\(\s*\d+\s*(?:[–-]\s*\d+\s*)?(?:hrs?|hours)\s*(?:\/|per|a)\s*(?:week|wk)\s*\)|\((?:part|full)[- ]time\)/gi, ' ');
      let pieces = splitPieces(text);
      // "Software Engineer at Google"
      pieces = pieces.flatMap((p) => { const m = p.match(/^(.*\S)\s+at\s+(\S.*)$/i); return m && TITLE_WORDS.test(m[1]) ? [m[1], m[2]] : [p]; });
      const score = (p) => (TITLE_WORDS.test(p) ? 3 : 0) - (COMPANY_WORDS.test(p) ? 2 : 0);
      const ranked = pieces.slice().sort((a, b) => score(b) - score(a));
      if (pieces.length === 1) {
        if (score(pieces[0]) > 0) job.title = pieces[0]; else job.company = pieces[0];
      } else if (pieces.length > 1) {
        if (score(ranked[0]) > score(ranked[ranked.length - 1])) {
          job.title = ranked[0];
          job.company = pieces.find((p) => p !== job.title) || '';
        } else { job.company = pieces[0]; job.title = pieces[1]; }
      }
      job.title = titleCase(job.title);
      job.company = titleCase(job.company);
      job.description = e.body.map(clean).filter(Boolean).map((b) => '• ' + b).join('\n');
      if (job.title || job.company) jobs.push(job);
    }
    // Same company, several roles: a header with only a title inherits the previous company.
    for (let i = 1; i < jobs.length; i++) {
      if (!jobs[i].company && jobs[i - 1].company) {
        jobs[i].company = jobs[i - 1].company;
        if (!jobs[i].location) jobs[i].location = jobs[i - 1].location;
      }
    }
    return jobs.slice(0, 15);
  }

  function degreeLevel(d) {
    const s = d.toLowerCase().replace(/\./g, '');
    if (/ph ?d|doctor/.test(s)) return 'Doctorate';
    if (/\bmba\b/.test(s)) return "Master's";
    if (/master|\bm ?s(c)?\b|\bm ?a\b|\bmeng\b|\bmfa\b/.test(s)) return "Master's";
    if (/bachelor|\bb ?s|\bb ?a\b|\bbsc\b|\bbeng\b|\bbfa\b|\bbba\b/.test(s)) return "Bachelor's";
    if (/associate|\ba ?a\b|\ba ?s\b|\baas\b/.test(s)) return "Associate's";
    if (/high school|ged/.test(s)) return 'High School';
    if (/\bjd\b/.test(s)) return 'Juris Doctor';
    if (/\bmd\b/.test(s)) return 'Doctor of Medicine';
    if (/certificate|diploma/.test(s)) return 'Certificate';
    return '';
  }

  function parseEducation(lines) {
    // Entries begin at a line naming a school (or a degree, when the school comes second).
    const groups = [];
    let cur = null;
    for (const l of lines) {
      const isSchool = SCHOOL_RE.test(l) && !BULLET_RE.test(l);
      if (isSchool && (!cur || cur.hasSchool)) { cur = { lines: [], hasSchool: false }; groups.push(cur); }
      if (!cur) { cur = { lines: [], hasSchool: false }; groups.push(cur); }
      if (isSchool) cur.hasSchool = true;
      cur.lines.push(l);
    }
    const out = [];
    for (const g of groups) {
      let text = g.lines.filter((l) => !BULLET_RE.test(l) || /gpa|degree|major/i.test(l)).join('\n');
      const ed = { school: '', degree: '', level: '', field: '', start: '', end: '', gpa: '' };
      const gpa = GPA_RE.exec(text);
      if (gpa) { ed.gpa = gpa[1] || gpa[2]; text = text.replace(gpa[0], ' '); }
      const r = RANGE_RE.exec(text);
      if (r) { ed.start = fmtDate(r[1]); ed.end = /present|current|now/i.test(r[2]) ? '' : fmtDate(r[2]); text = text.replace(r[0], '\n'); }
      else { const sd = SINGLE_RE.exec(text); if (sd) { ed.end = fmtDate(sd[2]); text = text.replace(sd[0], '\n'); } }
      const loc = findLocation(text);
      if (loc) text = text.replace(loc.text, '\n');
      // Keep "University of California, Berkeley" whole; only split on commas
      // when the same piece also holds the degree ("M.S. in HCI, Carnegie Mellon University").
      const strong = text.split(/\n|\s{3,}|\t|\s+[|•·]\s+|\s+[–—]\s+/).map(clean).filter(Boolean);
      const parts = strong.flatMap((p) => (SCHOOL_RE.test(p) && (DEGREE_LONG.test(p) || DEGREE_SHORT.test(p)) ? p.split(/,\s+/) : [p]));
      const schoolPiece = parts.find((p) => SCHOOL_RE.test(p) && !DEGREE_LONG.test(p)) || '';
      ed.school = titleCase(clean(schoolPiece));
      const rest = parts.filter((p) => p !== schoolPiece).join('\n');
      const dm = DEGREE_LONG.exec(rest) || DEGREE_SHORT.exec(rest);
      if (dm) {
        ed.degree = clean(dm[0].replace(/\b(minor|concentration)\b.*$/i, ''));
        const inField = ed.degree.match(/\b(?:in|of)\s+([A-Z][^,|]*)$/);
        const afterAbbr = ed.degree.match(/^(?:B|M|A)\.?\s?[A-Za-z]{1,3}\.?\s+(?:in\s+)?([A-Z].*)$/);
        const field = inField ? inField[1].replace(/^(science|arts|engineering|business administration)\s+in\s+/i, '') : afterAbbr ? afterAbbr[1] : '';
        ed.field = clean(field.replace(/^(science|arts)$/i, ''));
        ed.level = degreeLevel(ed.degree);
      }
      const major = /\bmajor\s*:?\s*([^,|\n]+)/i.exec(text);
      if (major && !ed.field) ed.field = clean(major[1]);
      if (ed.school || ed.degree) out.push(ed);
    }
    return out.slice(0, 8);
  }

  function parseSkills(lines) {
    const out = [];
    for (const l of lines) {
      const body = l.replace(BULLET_RE, '').replace(/^[A-Za-z &/]{2,30}:\s*/, '');
      for (const p of body.split(/[,;|•·]|\s{3,}/)) {
        const s = clean(p).replace(/\.$/, '');
        if (s && s.length <= 40 && !out.some((x) => x.toLowerCase() === s.toLowerCase())) out.push(s);
      }
    }
    return out.slice(0, 50);
  }

  function parseContact(headLines, all) {
    const c = { fullName: '', firstName: '', lastName: '', email: '', phone: '', linkedin: '', github: '', website: '', location: '' };
    const head = headLines.length ? headLines : all.slice(0, 3);
    const top = head.join('\n');
    const email = top.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/) || all.join('\n').match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
    if (email) c.email = email[0];
    const phone = top.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/);
    if (phone) c.phone = phone[0].trim();
    const li = top.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w%-]+\/?/i);
    if (li) c.linkedin = li[0].replace(/\/$/, '');
    const gh = top.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+\/?/i);
    if (gh) c.github = gh[0].replace(/\/$/, '');
    const urls = top.match(/(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|io|dev|me|net|org|co|ai|app|xyz|site|page|design|tech|portfolio)(?:\/[^\s|,]*)?/gi) || [];
    const site = urls.find((u) => !/linkedin|github|gmail|yahoo|outlook|hotmail|icloud/i.test(u) && !(c.email && c.email.includes(u.replace(/^https?:\/\/(www\.)?/, ''))));
    if (site) c.website = site.replace(/\/$/, '');
    for (const l of head) {
      const loc = findLocation(l.replace(c.email, ''));
      if (loc) { c.location = loc.value; break; }
    }
    for (const l of (headLines.length ? headLines : all).slice(0, 5)) {
      const first = clean(l.split(/\s{3,}|\s[|•·]\s|,/)[0]);
      if (/^[A-Za-zÀ-ÿ.'-]+(?: [A-Za-zÀ-ÿ.'-]+){1,3}$/.test(first) && first.length <= 40 && !headingOf(first) && !TITLE_WORDS.test(first)) {
        c.fullName = titleCase(first);
        const parts = c.fullName.split(' ').filter((p) => !/^[A-Z]\.?$/.test(p) || c.fullName.split(' ').length === 2);
        c.firstName = parts[0];
        c.lastName = parts.length > 1 ? parts[parts.length - 1] : '';
        break;
      }
    }
    return c;
  }

  self.JF_parseResumeText = function (text) {
    const all = String(text || '').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
    const sections = { header: [], experience: [], education: [], skills: [], other: [] };
    let cur = 'header';
    for (const raw of all) {
      const l = raw.trim();
      const h = headingOf(l);
      if (h) { cur = h; continue; }
      sections[cur].push(l);
    }
    return {
      contact: parseContact(sections.header, all.map((l) => l.trim())),
      experience: parseExperience(sections.experience),
      education: parseEducation(sections.education),
      skills: parseSkills(sections.skills),
    };
  };

  self.JF_degreeLevel = degreeLevel;

  // Total years of work experience (overlaps merged, internships excluded).
  self.JF_yearsOfExperience = function (experience, now = new Date()) {
    const toMonths = (s) => { const m = /^(?:(\d{2})\/)?(\d{4})$/.exec(s || ''); return m ? +m[2] * 12 + (m[1] ? +m[1] - 1 : 0) : null; };
    const spans = (experience || [])
      .filter((j) => !/\bintern(ship)?\b/i.test(j.title || ''))
      .map((j) => [toMonths(j.start), j.current || !j.end ? now.getFullYear() * 12 + now.getMonth() : toMonths(j.end)])
      .filter(([a, b]) => a != null && b != null && b >= a)
      .sort((x, y) => x[0] - y[0]);
    let total = 0, s = null, e = null;
    for (const [a, b] of spans) {
      if (s == null || a > e) { if (s != null) total += e - s; s = a; e = b; } else e = Math.max(e, b);
    }
    if (s != null) total += e - s;
    return Math.floor(total / 12);
  };
})();
