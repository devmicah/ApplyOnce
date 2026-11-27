// Usage: node test/parse-resume.mjs <file> [--text]
// Runs the extension's real resume reader (resume.js) on a file and prints the result.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

globalThis.self = globalThis;
const here = path.dirname(fileURLToPath(import.meta.url));
vm.runInThisContext(readFileSync(path.join(here, '..', 'resume.js'), 'utf8'));

const file = process.argv[2];
const bytes = new Uint8Array(readFileSync(file));
const text = await self.JF_extractResumeText(bytes, path.basename(file));
if (process.argv.includes('--text')) console.log(text + '\n-----');
const data = self.JF_parseResumeText(text);
data.yearsOfExperience = self.JF_yearsOfExperience(data.experience, new Date('2026-11-26'));
console.log(JSON.stringify(data, null, 1));
