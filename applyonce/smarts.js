// ApplyOnce "smarts": answers worked out from context instead of copied.
//   JF_intentOf(key)          -> intent id for a normalized question ("work_auth_us", "sponsorship", …)
//   JF_intentAnswer(f, answers) -> reuse an answer you gave to a differently worded question
//   JF_infer(f, ctx)          -> answers inferred from your resume, phone, location and the job page
//   JF_enrichProfile(profile) -> fills country / state / city gaps from phone and location
//   JF_pageCompany()          -> the company you're applying to (from the URL / page title)
//   JF_isCompanyQuestion(f)   -> "Have you worked for X?" questions (never fuzzy-matched)
(() => {
  const norm = self.JF_norm;

  // ======================================================================
  // Intents: one id per question meaning, however it's worded.
  // ======================================================================
  const US = '(us|u s|u s a|usa|united states( of america)?|america)';
  const INTENTS = [
    ['us_gov', new RegExp(`\\b(worked|work|been employed|employed|served|employee)\\b.*\\b(${US} |federal |state |local )?government\\b|\\bgovernment (employee|employment|agency)\\b|\\bpublic sector\\b`)],
    ['sponsorship', /\b(require|need|requiring|needing)\b.*\b(sponsor(ship)?|visa|h ?1 ?b|work permit)\b|\b(sponsor(ship)?|visa)\b.*\b(require|need|now or in the future)\b|^(visa )?sponsorship( required| needed)?$/],
    ['work_auth_us', new RegExp(`\\b(authori[sz]ed|authori[sz]ation|eligible|eligibility|permitted|allowed|legally (able|entitled)|legal right|right to work|legally work|lawfully work|can you work|able to work)\\b.*\\b${US}\\b|\\b${US}\\b.*\\b(work authori[sz]ation|authori[sz]ed to work|eligible to work|right to work)\\b`)],
    ['work_auth_job', /\b(authori[sz]ed|authori[sz]ation|eligible|eligibility|permitted|legally (able|entitled)|right to work|legally work|lawfully work|can you work|able to work)\b.*\b(country|countries|location|where|role|position|job|you applied|you are applying)\b|^(work authori[sz]ation|work eligibility|right to work)( status)?$/],
    ['citizen_us', new RegExp(`\\b${US} citizen\\b|\\bcitizen of (the )?${US}\\b|\\b${US} (national|person)\\b`)],
    ['citizenship', /^(country of )?citizenship( status| country)?$|^(what is your |please list your )?(country of )?citizenship|^nationality$/],
    ['over_18', /\b(at least|over|older than|above) (the age of )?18\b|\b18 (years )?(of age|years old|or older|or over|\+)\b|\blegal (working )?age\b|\bage of majority\b/],
    ['relocate', /\brelocat/],
    ['onsite', /\b(on ?site|in (the )?office|in person|hybrid|commut(e|ing)|report to (the|our) office)\b/],
    ['background_check', /\bbackground (check|screening|investigation)\b|\bdrug (test|screen)/],
    ['previously_applied', /\b(previously|ever|already|before) (applied|submitted an application)\b|\bapplied (to|at|with|for) .*\b(before|previously|in the past)\b/],
    ['clearance', /\bsecurity clearance\b|\b(active|current) clearance\b/],
    ['non_compete', /non ?compete|non ?solicit|restrictive covenant/],
    ['relatives', /\b(relative|relatives|family member|related to|family members)\b/],
    ['how_heard', /how did you (hear|find|learn|come across|discover)|where did you (hear|find|learn|see|discover)|^(application |referral )?source$|how were you referred/],
    ['salary', /\b(salary|compensation|pay|wage)\b.*\b(expect|expectation|requirement|desired|range|target)|\b(expected|desired|target) (salary|compensation|pay|wage)/],
    ['start_date', /earliest (start|available|possible) date|when (can|could|would) you (start|begin|join)|available to (start|begin)|start date|notice period|availability to start/],
    ['hispanic', /hispanic|latin[oax]/],
    ['race', /\brace\b|ethnicity|ethnic (background|group|origin)/],
    ['gender', /\bgender\b|^sex$|^what is your sex$/],
    ['veteran', /veteran|military (service|status)/],
    ['disability', /disabilit/],
    ['pronouns', /pronoun/],
    ['sexual_orientation', /sexual orientation|\blgbt/],
    ['english', /\b(fluent|proficient|proficiency|fluency|speak|read and write)\b.*\benglish\b/],
    ['drivers_license', /driver ?s? licen[cs]e/],
  ];
  const NEG = /\b(not|never|no longer|cannot|can t|don t|do not|unable|nor)\b/;
  const EEO = new Set(['hispanic', 'race', 'gender', 'veteran', 'disability', 'pronouns', 'sexual_orientation', 'how_heard', 'salary', 'start_date']);
  const NO_SPONSOR = /without (the )?(need (for|of) |requiring |any )?(current or future |future |a |any )?(visa |employer |company |h ?1 ?b )?(sponsorship|visa)( now or in the future)?/g;

  const intentCache = new Map();
  self.JF_intentOf = function (key) {
    if (intentCache.has(key)) return intentCache.get(key);
    const nosponsor = NO_SPONSOR.test(key);
    NO_SPONSOR.lastIndex = 0;
    const k = key.replace(NO_SPONSOR, ' ');
    let out = null;
    for (const [id, re] of INTENTS) {
      if (!re.test(k)) continue;
      if (!EEO.has(id) && NEG.test(k)) break; // "Are you NOT authorized…": never guess
      out = nosponsor && id.startsWith('work_auth') ? id + '+nosponsor' : nosponsor && id === 'sponsorship' ? null : id;
      break;
    }
    intentCache.set(key, out);
    return out;
  };

  const kindGroup = (k) => ({ text: 't', textarea: 't', select: 'o', radio: 'o', combo: 'o', buttons: 'o', checkbox: 'b', checkboxGroup: 'g' })[k];
  const compatible = (a, b) => { const x = kindGroup(a), y = kindGroup(b); return x === y || (x !== 'b' && x !== 'g' && y !== 'b' && y !== 'g'); };
  const yesNo = (v) => { const s = norm(Array.isArray(v) ? v[0] : v); return /^(yes|y|true)\b/.test(s) || /^i am (authorized|eligible|a us citizen)/.test(s) ? true : /^(no|n|false)\b/.test(s) || /^i (am not|will not|do not)/.test(s) ? false : null; };

  function latest(answers, intent, f) {
    let best = null;
    for (const [k, a] of Object.entries(answers)) {
      if (self.JF_intentOf(k) !== intent || !compatible(a.kind, f.kind)) continue;
      if (!best || (a.updatedAt || 0) > (best.updatedAt || 0)) best = a;
    }
    return best;
  }

  // Your answer to the same question asked a different way.
  self.JF_intentAnswer = function (f, answers) {
    const intent = self.JF_intentOf(f.key);
    if (!intent) return null;
    const direct = latest(answers, intent, f);
    if (direct) return { value: direct.value, fuzzy: false };
    const yn = (id) => { const a = latest(answers, id, { kind: 'radio' }); return a ? yesNo(a.value) : null; };
    const citizen = yn('citizen_us');
    // Derived answers (flagged for a quick look)
    if (intent === 'work_auth_us' || intent === 'work_auth_job') {
      const other = yn(intent === 'work_auth_us' ? 'work_auth_job' : 'work_auth_us');
      const v = other != null ? other : citizen === true ? true : null;
      return v == null ? null : { value: v ? 'Yes' : 'No', fuzzy: true };
    }
    if (intent.endsWith('+nosponsor')) {
      const auth = yn('work_auth_us') ?? yn('work_auth_job') ?? (citizen === true ? true : null);
      const sponsor = yn('sponsorship') ?? (citizen === true ? false : null);
      if (auth === false || sponsor === true) return { value: 'No', fuzzy: true };
      if (auth === true && sponsor === false) return { value: 'Yes', fuzzy: true };
      return null;
    }
    if (intent === 'sponsorship' && citizen === true) return { value: 'No', fuzzy: true };
    return null;
  };

  // ======================================================================
  // The company you're applying to
  // ======================================================================
  self.JF_pageCompany = function () {
    const h = location.hostname, p = location.pathname.split('/').filter(Boolean);
    let slug = null;
    if (/greenhouse\.io$/.test(h)) slug = p[0] === 'embed' ? new URLSearchParams(location.search).get('for') : p[0];
    else if (/lever\.co$|ashbyhq\.com$|workable\.com$|bamboohr\.com$/.test(h)) slug = /bamboohr/.test(h) ? h.split('.')[0] : p[0];
    else if (/myworkdayjobs\.com$|myworkdaysite\.com$/.test(h)) slug = h.split('.')[0];
    else if (/smartrecruiters\.com$/.test(h)) slug = p[0] === 'oneclick-ui' ? p[2] : p[0];
    else if (/icims\.com$/.test(h)) slug = (h.match(/^(?:careers|jobs)-([^.]+)/) || [])[1];
    const title = document.title || '';
    const fromTitle = (title.match(/\b(?:at|@)\s+([A-Z0-9][\w&.'’ -]{0,40}?)(?:\s*[-|–—(]|\s*$)/) || [])[1]
      || (title.match(/^([A-Z0-9][\w&.'’ ]{0,30}?)\s*(?:careers|jobs)\b/i) || [])[1];
    const og = (document.querySelector('meta[property="og:site_name"]') || {}).content;
    const cands = [fromTitle, og].filter(Boolean).map((s) => s.trim());
    if (slug) {
      const s = slug.toLowerCase().replace(/[^a-z0-9]/g, '');
      const hit = cands.find((c) => { const n = c.toLowerCase().replace(/[^a-z0-9]/g, ''); return n && (n.includes(s) || s.includes(n)); });
      return hit || slug.replace(/[-_]+/g, ' ');
    }
    return cands[0] || null;
  };

  // ======================================================================
  // "Have you ever worked for X?"
  // ======================================================================
  const STOP = '(?=\\s+(?:or|and)\\s+(?:any\\s+of\\s+)?(?:its|their|it\'?s)\\s|\\s+(?:before|previously|in the past|at any time|in any capacity|as an?\\s|either|within|during)\\b|[,?(;]|\\s*$)';
  const EMPLOY_RES = [
    new RegExp(`\\b(?:worked|work|been employed|employed|interned|contracted|been an? (?:employee|intern|contractor|consultant))\\s+(?:for|at|by|with)\\s+(?:the\\s+)?(.+?)${STOP}`, 'i'),
    new RegExp(`\\b(?:current|former|previous|past|ex)[- ](?:or (?:a )?(?:former|current|previous|past) )?(?:employee|contractor|intern|worker|consultant)s?\\s+(?:of|at|for|with)\\s+(?:the\\s+)?(.+?)${STOP}`, 'i'),
    new RegExp(`\\b(?:currently|presently)\\s+(?:employed|working)\\s+(?:by|at|for|with)\\s+(?:the\\s+)?(.+?)${STOP}`, 'i'),
  ];
  const SELF_REF = /^(us|our (company|organization|organisation|team|firm|group)|this (company|organization|organisation|employer|firm)|the company|here|[a-z]+ here)$/i;
  const ALIASES = [['meta', 'facebook', 'instagram', 'whatsapp', 'meta platforms'], ['google', 'alphabet', 'youtube', 'deepmind'], ['amazon', 'aws', 'amazon web services', 'whole foods'],
    ['microsoft', 'linkedin', 'github'], ['x', 'twitter', 'x corp'], ['ibm', 'international business machines'], ['pwc', 'pricewaterhousecoopers'], ['ey', 'ernst young'],
    ['kpmg'], ['deloitte'], ['jpmorgan', 'jp morgan', 'jpmorgan chase', 'chase'], ['xpeng', 'xpeng motors', 'xiaopeng']];

  function companyTargets(f) {
    const q = String(f.question || '').replace(/\s+/g, ' ');
    if (/\b(worked|been employed|employed) here\b/i.test(q)) return { targets: ['@page'], currentOnly: false };
    for (const re of EMPLOY_RES) {
      const m = q.match(re);
      if (!m) continue;
      let t = m[1].trim().replace(/\s+(company|corporation|inc\.?|llc|ltd\.?)$/i, '');
      if (/government|military|armed forces|federal|agency/i.test(t)) return null;
      const currentOnly = /\b(current(ly)?|presently)\b/i.test(m[0]) && !/\b(former|previous|past|ever)\b/i.test(q);
      const targets = SELF_REF.test(t) ? ['@page'] : t.split(/\s*,\s*|\s+or\s+|\s+and\s+|\s*\/\s*/i).map((s) => s.trim()).filter(Boolean);
      return targets.length ? { targets, currentOnly } : null;
    }
    return null;
  }
  self.JF_isCompanyQuestion = (f) => !!companyTargets(f);

  function sameCompany(a, b) {
    const x = norm(a).replace(/\b(inc|llc|ltd|corp|corporation|co|company|group|plc|gmbh)\b/g, '').trim();
    const y = norm(b).replace(/\b(inc|llc|ltd|corp|corporation|co|company|group|plc|gmbh)\b/g, '').trim();
    if (!x || !y) return false;
    if (x === y) return true;
    const wordIn = (s, w) => w.length >= 3 && new RegExp(`(^| )${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(s);
    if (wordIn(x, y) || wordIn(y, x)) return true;
    return ALIASES.some((g) => g.some((n) => n === x || wordIn(x, n)) && g.some((n) => n === y || wordIn(y, n)));
  }

  // ======================================================================
  // Phone & location
  // ======================================================================
  const CC = { 1: 'United States', 7: 'Russia', 20: 'Egypt', 27: 'South Africa', 30: 'Greece', 31: 'Netherlands', 32: 'Belgium', 33: 'France', 34: 'Spain', 39: 'Italy',
    40: 'Romania', 41: 'Switzerland', 43: 'Austria', 44: 'United Kingdom', 45: 'Denmark', 46: 'Sweden', 47: 'Norway', 48: 'Poland', 49: 'Germany', 51: 'Peru', 52: 'Mexico',
    54: 'Argentina', 55: 'Brazil', 56: 'Chile', 57: 'Colombia', 60: 'Malaysia', 61: 'Australia', 62: 'Indonesia', 63: 'Philippines', 64: 'New Zealand', 65: 'Singapore',
    66: 'Thailand', 81: 'Japan', 82: 'South Korea', 84: 'Vietnam', 86: 'China', 90: 'Turkey', 91: 'India', 92: 'Pakistan', 233: 'Ghana', 234: 'Nigeria', 254: 'Kenya',
    351: 'Portugal', 353: 'Ireland', 358: 'Finland', 380: 'Ukraine', 852: 'Hong Kong', 880: 'Bangladesh', 886: 'Taiwan', 971: 'United Arab Emirates', 972: 'Israel' };
  const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia',
    FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine',
    MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
    NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
    PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia',
    WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico' };
  const CA_PROV = /\b(ON|QC|BC|AB|MB|SK|NS|NB|NL|PE|Ontario|Quebec|British Columbia|Alberta|Manitoba|Saskatchewan|Nova Scotia|New Brunswick|Canada)\b/;

  function phoneCountry(phone, location) {
    const p = String(phone || '').trim();
    const d = p.replace(/\D/g, '');
    if (!d) return null;
    if (/^(\+|00)/.test(p)) {
      const intl = p.startsWith('00') ? d.slice(2) : d;
      for (const len of [3, 2, 1]) {
        const code = intl.slice(0, len);
        if (CC[code]) return { code, country: code === '1' && CA_PROV.test(location || '') ? 'Canada' : CC[code] };
      }
      return null;
    }
    if (d.length === 10 || (d.length === 11 && d[0] === '1')) {
      return { code: '1', country: CA_PROV.test(location || '') ? 'Canada' : 'United States', area: (d.length === 11 ? d.slice(1) : d).slice(0, 3) };
    }
    return null;
  }

  function stateFrom(location) {
    const m = String(location || '').match(/,\s*([A-Z]{2})\b/);
    if (m && STATES[m[1]]) return { abbr: m[1], name: STATES[m[1]] };
    const full = Object.entries(STATES).find(([, n]) => new RegExp(`\\b${n}\\b`).test(location || ''));
    return full ? { abbr: full[0], name: full[1] } : null;
  }

  self.JF_enrichProfile = function (profile) {
    const p = Object.assign({}, profile);
    const loc = p.location || [p.city, p.state].filter(Boolean).join(', ');
    const st = stateFrom(loc);
    if (!p.state && st) p.state = st.name;
    if (!p.city && p.location && p.location.includes(',')) p.city = p.location.split(',')[0].trim();
    if (!p.country) {
      if (st) p.country = 'United States';
      else if (CA_PROV.test(loc)) p.country = 'Canada';
      else { const pc = phoneCountry(p.phone, loc); if (pc) p.country = pc.country; }
    }
    return p;
  };

  const COUNTRY_ALTS = { 'United States': ['United States of America', 'USA', 'US', 'U.S.'], 'United Kingdom': ['UK', 'Great Britain', 'England'] };

  // ======================================================================
  // Inference
  // ======================================================================
  const LEVEL_RANK = { 'High School': 1, Certificate: 1.5, "Associate's": 2, "Bachelor's": 3, "Master's": 4, 'Juris Doctor': 5, 'Doctor of Medicine': 5, Doctorate: 5 };
  const toMonths = (s) => { const m = /^(?:(\d{1,2})\/)?(\d{4})$/.exec(String(s || '')); return m ? +m[2] * 12 + (m[1] ? +m[1] - 1 : 11) : null; };
  const nowMonths = () => { const d = new Date(); return d.getFullYear() * 12 + d.getMonth(); };
  const levelAlts = (lvl) => { const base = lvl.replace(/'s$/, ''); return [`${lvl} Degree`, `${base}s`, base, `${base}'s degree or equivalent`]; };
  const isPhoneish = (k) => /(country|dial(ing)?|calling|international) (phone )?code|phone (number )?country( code)?|country phone code|^phone (code|prefix)$|^(country )?(dialing|dial) code$/.test(k);
  const textish = (f) => f.kind === 'text' || f.kind === 'textarea';

  self.JF_infer = function (f, ctx) {
    const k = f.key.replace(/^(what is|what s|please (select|indicate|enter|provide)|select|enter|indicate) (your )?/, '');
    const { profile = {}, rd } = ctx;
    const jobs = (rd && rd.experience) || [];
    const edus = (rd && rd.education) || [];

    // 1. Have you worked for <company>?
    const ct = companyTargets(f);
    if (ct) {
      if (!jobs.length) return null; // no work history to go on
      const page = ctx.company;
      const targets = ct.targets.map((t) => (t === '@page' ? page : t)).filter(Boolean);
      if (!targets.length) return null;
      const pool = ct.currentOnly ? jobs.filter((j) => j.current) : jobs;
      const hit = pool.some((j) => targets.some((t) => sameCompany(t, j.company)));
      return { value: hit ? 'Yes' : 'No', alts: hit ? [] : ['No, I have not'], why: 'company' };
    }

    // 2. Phone country code ("Country" picker right next to a phone number counts too)
    if (isPhoneish(k) || (f.nearPhone && /^(country|select country|country region|country\/region|phone country|code)$/.test(k))) {
      const pc = phoneCountry(profile.phone, profile.location);
      if (!pc) return null;
      if (textish(f)) return { value: '+' + pc.code };
      return { value: pc.country, alts: [`${pc.country} (+${pc.code})`, `${pc.country} +${pc.code}`, `+${pc.code}`, ...(COUNTRY_ALTS[pc.country] || [])] };
    }
    if (/^(phone )?area code$/.test(k)) { const pc = phoneCountry(profile.phone, profile.location); return pc && pc.area ? { value: pc.area } : null; }
    if (/^(phone )?(device )?type( of phone)?$|^phone device type$|^type of phone( number)?$/.test(k) && !textish(f)) return { value: 'Mobile', alts: ['Cell', 'Mobile Phone', 'Cell Phone', 'Personal'], fuzzy: true };

    // 3. Country / state of residence when the profile doesn't say
    if (/^(country|country of residence|current country|country region|country\/region|which country do you (currently )?(live|reside) in|in which country do you reside)$/.test(k) && profile.country) {
      return { value: profile.country, alts: COUNTRY_ALTS[profile.country] || [] };
    }
    if (/^(state|province|state province|state of residence|current state)$/.test(k) && profile.state) {
      const st = stateFrom(profile.state) || stateFrom(profile.location);
      return { value: profile.state, alts: st ? [st.abbr] : [] };
    }

    // 4. Employment & student status
    if (jobs.length && /^(are you )?currently employed$|^are you (currently )?working$|^current(ly)? employ(ed|ment)( status)?\?*$/.test(k)) {
      return { value: jobs.some((j) => j.current) ? 'Yes' : 'No', alts: jobs.some((j) => j.current) ? ['Employed'] : ['Unemployed'], fuzzy: true };
    }
    if (edus.length && /\b(currently (enrolled|a student|attending|studying|pursuing)|are you (a )?(current )?(student|enrolled)|student status|enrolled in (a )?(degree|college|university))\b/.test(k)) {
      const studying = edus.some((e) => { const m = toMonths(e.end); return m != null && m > nowMonths(); });
      return { value: studying ? 'Yes' : 'No', fuzzy: true };
    }

    // 5. Highest level of education: completed degrees only, unless the question asks otherwise
    if (edus.length && /\b(highest|level of education|education level|degree level)\b/.test(k) && !/\b(school|institution|university)\b/.test(k)) {
      const inProgress = /pursuing|in progress|current|working towards/.test(k);
      const done = edus.filter((e) => e.level && (inProgress || (toMonths(e.end) != null && toMonths(e.end) <= nowMonths())));
      const best = done.sort((a, b) => (LEVEL_RANK[b.level] || 0) - (LEVEL_RANK[a.level] || 0))[0];
      if (!best) return null;
      const higherInProgress = edus.some((e) => (LEVEL_RANK[e.level] || 0) > (LEVEL_RANK[best.level] || 0));
      return { value: best.level, alts: levelAlts(best.level), fuzzy: higherInProgress };
    }

    // 6. Age: anyone with a finished college degree or 2+ years of college is over 18
    if (self.JF_intentOf(f.key) === 'over_18' && !ctx.learnedOver18) {
      const college = edus.some((e) => (LEVEL_RANK[e.level] || 0) >= 2 && ((toMonths(e.end) != null && toMonths(e.end) <= nowMonths()) || (toMonths(e.start) != null && nowMonths() - toMonths(e.start) >= 24)));
      const earlyJob = jobs.some((j) => toMonths(j.start) != null && nowMonths() - toMonths(j.start) >= 12 * 6);
      return college || earlyJob ? { value: 'Yes', fuzzy: true } : null;
    }

    // 7. "Do you have experience with React and TypeScript?": yes only if your resume says so
    const ex = String(f.question || '').match(/\b(?:do you have|have you (?:had|got)|any)\s+(?:any\s+)?(?:professional\s+|prior\s+|previous\s+|hands[- ]on\s+|practical\s+|working\s+|direct\s+)?(?:experience|exposure|familiarity)\s+(?:with|in|using|working with|building)\s+(.+?)\s*\??$/i);
    if (ex && rd) {
      const wanted = ex[1].replace(/\b(the|a|an)\b/gi, ' ').split(/\s*,\s*|\s+or\s+|\s+and\s+|\s*\/\s*|\s*&\s*/i).map((s) => s.trim()).filter(Boolean);
      // Own normalizer: keeps "C++", "C#", "Node.js" and doesn't split "TypeScript".
      const lc = (s) => ` ${String(s).toLowerCase().replace(/[^a-z0-9+#.]+/g, ' ').replace(/\.(?=\s|$)/g, '')} `;
      const hay = lc([...(rd.skills || []), ...jobs.map((j) => `${j.title} ${j.description}`)].join(' | '));
      const has = (w) => { const n = lc(w).trim(); return !!n && hay.includes(` ${n} `); };
      if (wanted.length && wanted.length <= 6 && wanted.every(has)) return { value: 'Yes', fuzzy: true };
      return null; // never answer "No" from absence
    }
    return null;
  };
})();
