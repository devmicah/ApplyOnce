// node test/intents.mjs — checks that differently worded questions map to the same meaning.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
globalThis.self = globalThis;
for (const f of ['fields.js', 'smarts.js']) vm.runInThisContext(readFileSync(new URL('../' + f, import.meta.url), 'utf8'));
const cases = {
  work_auth_us: ['Are you legally authorized to work in the U.S.?', 'Can you legally work in the United States?', 'Are you eligible to work in the US?',
    'Do you have the legal right to work in the United States?', 'Are you currently authorized to work in the USA?', 'Are you able to lawfully work in the U.S.?', 'US work authorization'],
  work_auth_job: ['Are you authorized to work in the country for which you applied?', 'Are you legally eligible to work in the location of this role?', 'Work authorization'],
  'work_auth_us+nosponsor': ['Are you legally authorized to work in the United States without the need for visa sponsorship?', 'Are you authorized to work in the US without requiring sponsorship now or in the future?'],
  sponsorship: ['Will you now or in the future require visa sponsorship?', 'Do you need sponsorship to work in the US?', 'Will you require employer sponsorship for an H-1B visa?', 'Visa sponsorship required?'],
  over_18: ['Are you at least 18 years of age?', 'Are you 18 years or older?', 'Are you over the age of 18?', 'Are you of legal working age?'],
  us_gov: ['Have you ever worked for the U.S. government?', 'Have you been employed by the federal government?', 'Are you a current or former government employee?'],
  how_heard: ['How did you hear about us?', 'How did you hear about this position?', 'Where did you find this job?', 'Source'],
  citizen_us: ['Are you a U.S. citizen?', 'Are you a citizen of the United States?'],
  null: ['Are you NOT legally authorized to work in the United States?', 'Do you not require sponsorship?', 'What is your favorite color?'],
};
let bad = 0, total = 0;
for (const [want, qs] of Object.entries(cases)) for (const q of qs) {
  total++;
  const got = self.JF_intentOf(self.JF_norm(q));
  const ok = String(got) === want;
  if (!ok) bad++;
  console.log(ok ? '  ok ' : 'FAIL ', want.padEnd(24), '←', q, ok ? '' : `(got ${got})`);
}
console.log(`\n${total - bad}/${total} matched`);
process.exit(bad ? 1 : 0);
