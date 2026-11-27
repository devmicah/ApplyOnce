// Shared rules, loaded by the content script and the manage page.
// Profile fields are the "standard" questions that every application words a
// little differently. Each one is matched by the input's autocomplete attribute
// or by a pattern over the normalized question text (short questions only).
self.JF_STORE_KEY = 'applyonce';
self.JF_RESUME_KEY = 'applyonce_resume'; // { name, type, size, dataUrl, updatedAt }
// Details read from the resume, editable on the manage page:
// { source, sourceUpdatedAt, status, contact, experience[], education[], skills[], edited }
self.JF_RESUME_DATA_KEY = 'applyonce_resume_data';

self.JF_PROFILE_FIELDS = [
  { key: 'firstName', label: 'First name', ac: ['given-name'], re: /^(legal )?first names?( s)?$|^given names?( s)?$|^first$|^forenames?$/ },
  { key: 'lastName', label: 'Last name', ac: ['family-name'], re: /^(legal )?(last|family) names?( s)?$|^surnames?$|^last$/ },
  { key: 'fullName', label: 'Full name', ac: ['name'], re: /^(your )?(full |legal |full legal )?name$/ },
  { key: 'preferredName', label: 'Preferred name', ac: ['nickname'], re: /^preferred (first )?name$|^nickname$/ },
  { key: 'email', label: 'Email', ac: ['email'], re: /^(your )?e ?mail( address)?$|^(confirm|re enter|reenter|retype|verify) (your )?e ?mail( address)?$/ },
  { key: 'phone', label: 'Phone', ac: ['tel', 'tel-national'], re: /^(your )?(mobile |cell |primary )?(phone|telephone|mobile)( number| no)?$/ },
  { key: 'linkedin', label: 'LinkedIn URL', ac: [], re: /linkedin/ },
  { key: 'github', label: 'GitHub URL', ac: [], re: /github/ },
  { key: 'website', label: 'Website / portfolio', ac: ['url'], re: /^(personal )?(website|portfolio|site)( url| link)?$|^other website$/ },
  { key: 'address', label: 'Street address', ac: ['street-address', 'address-line1'], re: /^(street )?address( line 1)?$/ },
  { key: 'city', label: 'City', ac: ['address-level2'], re: /^(current )?city$/ },
  { key: 'state', label: 'State / province', ac: ['address-level1'], re: /^(state|province|state province|region)$/ },
  { key: 'zip', label: 'ZIP / postal code', ac: ['postal-code'], re: /^(zip|postal|zip postal|postcode)( code)?$/ },
  { key: 'country', label: 'Country', ac: ['country', 'country-name'], re: /^country( of residence)?$/ },
  { key: 'location', label: 'Location', ac: [], re: /^(current )?location( city)?$/ },
];

// Never read, store, or fill these.
self.JF_SENSITIVE = /password|passcode|\bssn\b|social security|credit card|card number|\bcvv\b|\bcvc\b|routing number|bank account|account number|passport number|licen[cs]e number|\btax id\b|\bitin\b|\bpin\b|one time code|verification code|security code/;
// Consent checkboxes must always be ticked by you.
self.JF_CONSENT = /\bi agree\b|\bagree to\b|consent|acknowledge|certify|attest|terms (and|of)|privacy (policy|notice)|i have read|i understand/;
// Company-specific / essay questions: never remembered.
self.JF_ESSAY = /\bwhy\b.*\b(you|company|role|position|team|join|interest|us|here)\b|cover letter|tell us about|describe a time|anything else/;
// Time-sensitive answers: not worth remembering.
self.JF_EPHEMERAL = /\btoday\b|^date$|signature date|^signature$/;

self.JF_norm = function (s) {
  s = String(s || '');
  // Split camelCase only for identifiers (e.g. name="firstName"), not prose like "LinkedIn".
  if (!/\s/.test(s)) s = s.replace(/([a-z])([A-Z])/g, '$1 $2');
  return s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\((required|optional)\)|\brequired\b|\boptional\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 250);
};

self.JF_emptyData = function () {
  return { settings: { autoLearn: true }, profile: {}, answers: {} };
};
